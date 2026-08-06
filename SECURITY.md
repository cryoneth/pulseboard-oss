# Security policy

## Reporting a vulnerability

Please report security issues **privately**, not through a public issue.

Use GitHub's [private vulnerability
reporting](https://github.com/cryoneth/pulseboard-oss/security/advisories/new) on
this repository. Include the affected version or commit, what an attacker can
achieve, and reproduction steps if you have them.

Expect an initial response within a few days. Please give a reasonable window
for a fix before disclosing publicly.

## Scope

Pulseboard is self-hosted software with no service component — there is no
Pulseboard server to attack. Relevant findings are things like:

- Authentication or session bypass on the dashboard
- Escaping the read-only constraint of SQL Lab
- Leakage of message content, encrypted excerpts, or the encryption key
- Privilege escalation past the Discord role authorization checks
- Injection through Discord-supplied values (names, topics, message content)

Out of scope: anything requiring a deliberately misconfigured deployment, such
as exposing the dashboard publicly with `DASHBOARD_ALLOW_REMOTE=true` and no
reverse proxy, or committing a real `.env`.

## Operator responsibilities

Pulseboard's safety depends on how it is run. See
[docs/SECURITY-OPERATIONS.md](docs/SECURITY-OPERATIONS.md) for the threat model
and [docs/PUBLIC-SERVER-CHECKLIST.md](docs/PUBLIC-SERVER-CHECKLIST.md) for
pre-deployment steps. In short:

- Never commit `.env`, `data/*.sqlite`, or files from `data/backups/`.
- Use a 32+ character random `DASHBOARD_TOKEN` and treat it as a password —
  anyone holding it sees all recorded analytics.
- Rotate the Discord bot token immediately if it is ever exposed.
- Keep the dashboard on loopback unless it is behind HTTPS and access control.
- Enable content analysis only with the appropriate disclosure to your members.
