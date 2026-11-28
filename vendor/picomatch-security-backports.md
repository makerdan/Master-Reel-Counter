# Picomatch security backports

These two small local compatibility packages retain the API and source line
required by existing consumers while upstream has not published a release
outside the affected `<=4.0.7` range for GHSA-fc5q-39xc-vjpf.

- `picomatch-v2-compat` is based on the installed picomatch 2.3.2 files. Its
  repeated-star fix follows upstream PR
  [#246](https://github.com/micromatch/picomatch/pull/246), commit
  `f03bec2c02e46f063fbfdc161aae1d0f854b2565`.
- `picomatch-v4-compat` is based on the installed picomatch 4.0.4 files. Its
  narrow leading-quantifier fix follows upstream PR
  [#238](https://github.com/micromatch/picomatch/pull/238), merged commit
  `44f192261f312ddf236cb7bdc05d8f22663f98f9`.

The internal package names are intentional: they identify patched local
distributions rather than claiming an unpublished upstream picomatch version.
Overrides are limited to the existing `^2.3.1` and `^4.0.2` consumer ranges.
Both packages retain the original MIT license notices. Regression tests resolve
them from the real `micromatch`, Vite and tinyglobby consumers, exercise bounded
adversarial patterns, and retain the existing glob and build/HMR coverage.
