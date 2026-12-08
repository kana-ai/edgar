### Fixed

- A Vanta test that fails on a website, such as an expired certificate, weak TLS or no https redirect, now carries a live check of the site in its card: the certificate, the TLS versions it accepts and where http and https redirect. Before, triage could only repeat what Vanta said, and asked people to fix a site that already passed.
