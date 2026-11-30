# The headless browser the capture verb of edgar-stack-run runs. Build it once as the stack user, and
# again to take Chromium's security fixes; the helper refuses to capture until edgar-capture:1 exists.
FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk add --no-cache chromium font-dejavu && adduser -D -u 10001 capture
USER capture
