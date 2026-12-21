## Summary

<!-- Provide a concise summary of what this pull request changes and why. -->

## Related Issue

<!-- Link any related issues or discussions, e.g. Closes #123 or Relates to #456 -->

- Closes #

## Type of Change

- [ ] `feat`: New feature (backward-compatible enhancement)
- [ ] `fix`: Bug fix (backward-compatible fix)
- [ ] `docs`: Documentation or examples update
- [ ] `refactor`: Internal code refactoring without functional changes
- [ ] `perf`: Performance improvement
- [ ] `test`: Adding or improving tests
- [ ] `build` / `ci` / `chore`: Build system, CI, tooling, or maintenance
- [ ] Breaking change (describe migration steps below)

## Implementation Details

<!-- Explain key architectural decisions, modified modules, and edge cases handled. -->

## Testing Performed

<!-- Describe the unit, integration, and verification checks executed. -->

- [ ] `npm run validate` passed locally (Prettier, ESLint, TypeScript, dual build, package check, 100% test coverage)
- [ ] Added or updated unit and/or integration tests for all changed behavior

## Documentation Updates

- [ ] Updated `README.md` (if public API, CLI, or configuration changed)
- [ ] Updated `CHANGELOG.md` and/or `MIGRATION.md` (if applicable)
- [ ] Updated JSDoc / TypeScript types or examples (if applicable)
- [ ] No documentation updates required

## Backward Compatibility Considerations

<!-- Confirm compatibility with existing `schemaVersion: 1` fixtures, public exports, ESM/CJS consumers, and zero runtime dependencies. -->

- [ ] Preserves backward compatibility with existing fixture files and public APIs
- [ ] Preserves zero runtime dependencies and browser-safe module boundaries (`src/browser/`, `src/core/`)

## Contributor Checklist

- [ ] My commits follow the [Conventional Commits](https://www.conventionalcommits.org/) specification
- [ ] My code follows the repository style, formatting, and linting rules
- [ ] Test coverage remains at 100% across statements, branches, functions, and lines (with zero coverage-ignore pragmas)
- [ ] No secrets, temporary fixtures, or unintended generated files are included
