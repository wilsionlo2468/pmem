<!-- pman:rules:begin -->
# pman project rules - pmem

Constraints every session must follow:

- Every feature change updates its spec before merge (#specs)
- Exit codes are API: never change them in minor versions (#contract)
- stdout carries results only; noise goes to stderr (#contract)

Re-generate with: pman rules export
<!-- pman:rules:end -->
