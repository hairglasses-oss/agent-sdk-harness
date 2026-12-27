# Security

This is a small demonstration project. It has one version, 0.1.0 (see `CHANGELOG.md`), and no supported release line beyond the current
`main` branch.

If you find a way for a worker to write outside its item directory, run a command outside the
allowlist, or have an item counted as done without an accepted review, please report it privately.
Use GitHub private vulnerability reporting: open the repository Security tab and choose
"Report a vulnerability". If that is not available to you, email mitch@hairglasses.studio.
Never open a public issue for a vulnerability. Describe the steps and the expected and actual
result, and do not include credentials or other secrets in the report.

Known limits are listed in the README under "Limits". Directory scoping is not a sandbox, so
reports that restate those limits are welcome as documentation fixes, not as vulnerabilities.
