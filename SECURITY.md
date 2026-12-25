# Security policy

## Reporting a vulnerability

Please report security problems **privately** to: `security@example.invalid` (**placeholder - the owner must replace this with a real, monitored address before launch**).

Do not open a public issue or pull request for a vulnerability, and do not test against other people's restaurants' data.
Include what you found, how to reproduce it, and what you think the impact is. Screenshots and request/response samples are welcome, but please leave out real customer data and any secrets you came across.

## What to expect

- We acknowledge a report within **3 working days** and aim to confirm or reject it within **10 working days**.
- We keep you updated and tell you when it is fixed. With your agreement we credit you; if you prefer, we do not name you.
- We ask for reasonable time (normally **90 days**) to fix an issue before it is made public.

## Good-faith research

We will not take legal action against research that: stays within the rules above, avoids privacy violations, data destruction and service disruption
(no denial-of-service, no mass scanning, no social engineering of staff or customers), and stops as soon as it has shown the problem.

## Scope

In scope: the restaurant app, the platform admin console, the landing page and the API.
Out of scope: findings that need a rooted device, missing best-practice headers with no demonstrated impact, and reports from automated scanners without a working proof.

## Handling secrets

If you find a credential (a password, token or connection string) in this repository or in a response, **do not use it**. Report it and we will rotate it.
A machine-readable version of this contact is served at `/.well-known/security.txt` on the website.
