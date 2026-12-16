// L033-recursion: the `recursion` compile stage (DESIGN.md "Compile stages"): rules and
// functions that depend on themselves, directly or through other rules, are
// rego_recursion_error, as OPA v1.23.0's compiler reports them. The dependency graph's nodes
// are rule sets; a rule depends on every rule set a `data` ref in it may read (the set at or
// under the ref's path, or the set the ref extends past) and on every function it calls. A
// ref with a dynamic segment makes a may-be edge: a cycle through one is "may be recursive",
// explained by the values the dynamic segments would have to take. Every rule set on a cycle
// is reported, last found first, as OPA orders them.

import { walk } from '../core/ast-walk.js';
import { onStageError } from '../core/compile.js';
import { CODES, compileErrors } from '../core/errors.js';
import { defineStage } from '../core/registry.js';
import { refPathText } from '../core/text.js';
import { compareStrings, isNumber, keyOf } from '../core/value.js';
import { treeNodeAt } from './modules.js';

function groundPrefix(ref) {
  const out = [];
  for (const seg of ref.path) {
    if (seg.kind !== 'Scalar') break;
    out.push(seg.value);
  }
  return out;
}

function segKey(v) {
  return isNumber(v) ? `n:${v.text}` : keyOf(v);
}

function segText(v) {
  return isNumber(v) ? v.text : JSON.stringify(v);
}

function segName(seg) {
  if (seg.kind === 'Var') return seg.text ?? seg.name;
  return seg.text ?? null;
}

function refEdges(ref, sets, out) {
  for (const s of sets) {
    const n = Math.min(ref.path.length, s.path.length);
    let may = false;
    let matches = true;
    const binds = [];
    for (let i = 0; i < n; i += 1) {
      const seg = ref.path[i];
      if (seg.kind === 'Scalar') {
        if (segKey(seg.value) !== segKey(s.path[i])) { matches = false; break; }
      } else {
        may = true;
        const name = segName(seg);
        if (name !== null) binds.push(`${name} is ${segText(s.path[i])}`);
      }
    }
    if (!matches) continue;
    const explain = may && binds.length > 0
      ? ` (${ref.text} refers to ${refPathText(s.path)} if ${binds.join(' and ')})`
      : '';
    const prev = out.find((e) => e.to === s.node);
    if (prev === undefined) out.push({ to: s.node, may, explain });
    else if (prev.may && !may) { prev.may = false; prev.explain = ''; }
  }
}

function collectEdges(rule, sets, out, byPath) {
  walk([rule], (node) => {
    if (node.kind === 'Ref' && node.head.kind === 'Var' && node.head.name === 'data') {
      refEdges(node, sets, out);
    }
    if (node.kind === 'Call' && node.target?.kind === 'function') {
      const entry = byPath.get(node.target.path.map(segKey).join('/'));
      if (entry !== undefined && !out.some((e) => e.to === entry.node)) {
        out.push({ to: entry.node, may: false, explain: '' });
      }
    }
  });
}

function findCycle(start, byNode) {
  const path = [start];
  const via = [];
  const onPath = new Set([start]);
  const done = new Set();
  const dfs = (cur) => {
    for (const edge of byNode.get(cur)?.edges ?? []) {
      if (edge.to === start) return { cycle: [...path, start], edges: [...via, edge] };
      if (onPath.has(edge.to) || done.has(edge.to)) continue;
      path.push(edge.to);
      via.push(edge);
      onPath.add(edge.to);
      const hit = dfs(edge.to);
      if (hit !== null) return hit;
      path.pop();
      via.pop();
      onPath.delete(edge.to);
    }
    done.add(cur);
    return null;
  };
  return dfs(start);
}

/** checkRecursion(program): the `recursion` stage; every cycle of the rule graph reported. */
export function checkRecursion(program) {
  if (program.tree === null || program.tree === undefined) return;
  const ordered = program.modules.map((mod, i) => ({ mod, file: mod.name ?? `module-${i}.rego` }))
    .sort((a, b) => compareStrings(a.file, b.file)).map((x) => x.mod);
  const sets = [];
  const byNode = new Map();
  const entryOf = (mod, rule) => {
    const pkg = mod.package.path.map((s) => s.value);
    const node = treeNodeAt(program.tree, [...pkg, rule.ref.head.name, ...groundPrefix(rule.ref)]);
    if (!node?.rules) return undefined;
    if (!byNode.has(node)) {
      const entry = { node, path: node.path, edges: [] };
      byNode.set(node, entry);
      sets.push(entry);
    }
    return byNode.get(node);
  };
  for (const mod of ordered) for (const rule of mod.rules) entryOf(mod, rule);
  const byPath = new Map(sets.map((s) => [s.path.map(segKey).join('/'), s]));
  for (const mod of ordered) {
    for (const rule of mod.rules) {
      const entry = entryOf(mod, rule);
      if (entry !== undefined) collectEdges(rule, sets, entry.edges, byPath);
    }
  }
  const errors = [];
  for (const start of sets) {
    const found = findCycle(start.node, byNode);
    if (found === null) continue;
    const mayEdge = found.edges.find((e) => e.may);
    const kind = mayEdge !== undefined ? 'may be recursive' : 'is recursive';
    const chain = found.cycle.map((n) => refPathText(byNode.get(n).path)).join(' -> ');
    errors.push({
      code: CODES.recursion,
      message: `rule ${refPathText(start.path)} ${kind}: ${chain}${mayEdge?.explain ?? ''}`,
    });
  }
  if (errors.length > 0) throw compileErrors(errors.reverse());
}

defineStage('recursion', checkRecursion);

// The modules stage's reduced recursion check (short cycles only, no dynamic-segment
// explanation) runs before this stage; when it fires, this stage's full check answers
// instead, so the error is OPA's whole one.
onStageError((stage, error, program) => {
  if (error?.code !== CODES.recursion || program.tree == null) return false;
  checkRecursion(program);
  return false;
});
