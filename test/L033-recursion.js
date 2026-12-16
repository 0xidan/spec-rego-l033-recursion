// L033-recursion: rules and functions that depend on themselves (DESIGN.md "Leaves").
// Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query = 'data.test.s') => rego({ modules, query });
const fails = (modules, message, query) => assert.throws(
  () => run(modules, query),
  { name: 'RegoError', code: 'rego_recursion_error', message },
);

test('a three-rule cycle is reported even when the query never touches it', () => {
  fails(
    ['package test\np := data.test.q\nq := data.test.r\nr := data.test.p\ns := 1'],
    'rule data.test.r is recursive: data.test.r -> data.test.p -> data.test.q -> data.test.r',
  );
});

test('a four-rule cycle through functions', () => {
  fails(
    ['package test\nf(x) := g(x)\ng(x) := h(x)\nh(x) := f(x)\ns := 1'],
    'rule data.test.h is recursive: data.test.h -> data.test.f -> data.test.g -> data.test.h',
  );
});

test('a dynamic segment makes a may-be cycle, explained', () => {
  fails(
    ['package policy\nrule := data[input.path]'],
    'rule data.policy.rule may be recursive: data.policy.rule -> data.policy.rule'
      + ' (data[input.path] refers to data.policy.rule if input.path is "policy")',
    'data.policy.rule',
  );
});

test('a variable segment in a longer cycle is explained', () => {
  fails(
    ['package test\np := data[x].q\nq := data.test.r\nr := data.test.p\ns := 1'],
    'rule data.test.r may be recursive: data.test.r -> data.test.p -> data.test.q -> data.test.r'
      + ' (data[x].q refers to data.test.q if x is "test")',
  );
});

test('acyclic dependencies and dynamic refs elsewhere pass', () => {
  assert.equal(
    run(['package test\np := 1\nq := data.test.p\ns := data.other[input.k]'], 'data.test.q'),
    '[{"expressions":[{"text":"data.test.q","value":1}]}]',
  );
});
