# The gate a pre-commit hook runs: lint, then build and tests
# (`npm test` runs tsc before the tests). The tests build their own temporary
# repositories, so the git variables a hook runs under (GIT_INDEX_FILE in a
# worktree, or after `git commit -a`) are cleared first.
.PHONY: check
check:
	npx --no-install biome lint src test
	env -u GIT_INDEX_FILE -u GIT_DIR -u GIT_WORK_TREE -u GIT_PREFIX npm test
