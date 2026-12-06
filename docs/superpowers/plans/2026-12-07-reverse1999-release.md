# Reverse:1999 release plan

1. Use the existing locale extractor and release review rules to build login and story payloads. Keep story values keyed by source table and game language ID, and report stale values before build. Verify with a fixture and PC Global 3.9.1 files.
2. Identify a supported way for a standalone adapter to receive the login and story tables. Use the working author trace and the failed substitution trace as references for file loading. Keep the original game tables as a baseline for repeatable tests.
3. On a full copy, verify the intro action and one story line with Vietnamese diacritics. Verify that the original game content loads when the adapter and its data are removed.
4. Bind installer creation to evidence from the exact adapter, payload and game version tested. Test installation and rollback on a copy before publishing.

The existing traces show a successful read of the substituted login file followed by English UI. Repeating that substitution does not validate an independent adapter. The story payload generated in step 1 is for development until steps 2–4 are verified.
