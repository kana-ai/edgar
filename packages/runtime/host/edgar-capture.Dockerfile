# The headless browser the capture verb of edgar-stack-run runs. Build it once as the stack user, and
# again to take Chromium's security fixes; the helper refuses to capture until edgar-capture:1 exists.
FROM alpine:3.25.0@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
RUN apk add --no-cache chromium font-dejavu && adduser -D -u 10001 capture
USER capture
