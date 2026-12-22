# Verification

Run these commands in a disposable clean clone with Node.js 22.12+ and 24. No installation is needed to test the core.

~~~sh
npm test
node example.mjs
npm pack --dry-run
npm pack
~~~

Install the tarball in an empty ESM project. Copy the package-name import example from README.md to smoke.mjs. Run node smoke.mjs from there. Confirm that it runs without the source checkout. Verify declarations with a strict NodeNext TypeScript consumer. Inspect packed files for unintended data, absolute paths and private imports.

## Acceptance case

The next listing omits a manual because a folder is unreadable. Mark it unknownAfter. Later a complete listing confirms the removal. A renamed file with changed content must report both changes.

## Negative test requirements

- Reject duplicate IDs, mismatched scope or bundle, same revision comparisons and empty content identifiers.
- Compare independently of input order. Equal labels or content must never merge different IDs.
- Emit added, removed, replaced and renamed where justified. Return both replaced and renamed when both changed.
- If the absent side is incomplete, use unknownBefore or unknownAfter. Expose incomplete coverage even when no changes were found.

## Before a release

Replay previous examples. Compare expected JSON outputs and errors, including unknown states. Test frozen input and repeated calls. Report operating system, Node version and test count. Mark untested environments explicitly. Run at least one independent oracle or property test for each new algorithm. Include one minimized regression for every bug found.
