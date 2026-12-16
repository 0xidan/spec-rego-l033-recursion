# L033-recursion

The `recursion` compile stage: a rule or function that depends on itself, directly or
through other rules, is `rego_recursion_error`. Dependencies are the rule sets a `data`
ref may read and the functions a rule calls; a dynamic ref segment makes a may-be edge,
and a cycle through one is reported as "may be recursive" with the values the dynamic
segments would have to take. Every rule set on a cycle is reported, last found first.
