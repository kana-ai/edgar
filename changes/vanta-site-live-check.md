### Fixed

- A Vanta test that fails on a website, such as an expired certificate, weak TLS or no https redirect, can now carry a live check of the site in its card: the certificate, the TLS versions it accepts and where http and https redirect. List the websites the check may reach in the mount's new `websites` option; it is empty by default, and then nothing is checked. A failing website that is not listed says so on the card. Before, triage could only repeat what Vanta said, and asked people to fix a site that already passed.
