# The headless browser the capture verb of edgar-stack-run runs. Build it once as the stack user, and
# again to take Chromium's security fixes; the helper refuses to capture until edgar-capture:1 exists.
FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache chromium font-dejavu && adduser -D -u 10001 capture
USER capture
