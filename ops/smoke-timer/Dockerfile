# The smoke timer: starts .github/workflows/tutor-smoke.yml every 10 minutes, because GitHub's own schedule for it
# ran only a few times a day. Results, secrets and failure emails stay in GitHub Actions. See ops/smoke-timer/README.md.
FROM alpine:3.21
RUN apk add --no-cache curl ca-certificates
COPY run.sh /run.sh
RUN chmod +x /run.sh
CMD ["/run.sh"]
