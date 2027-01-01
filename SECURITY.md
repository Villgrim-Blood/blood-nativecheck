# Security policy

This is an experimental release candidate, not a security scanner or sandbox. Do not use a passing preflight result as proof that project code can safely execute or build.

Preflight reads only explicit or discovered local package manifests and metadata for confined declared paths. It does not fetch packages, execute target code, or write project files. It refuses symbolic native inputs, but is not safe against hostile concurrent mutation of the directory tree. Run on stable, trusted filesystem snapshots.

For suspected vulnerabilities, use the repository's private GitHub vulnerability reporting feature if enabled. Otherwise open a minimal public issue omitting secrets, exploit payloads, and private project content, and request a suitable private contact. Include version, environment and the security boundary believed to be violated.
