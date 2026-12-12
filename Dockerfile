# syntax=docker/dockerfile:1
FROM golang:1.25-alpine AS build

WORKDIR /src
RUN apk add --no-cache ca-certificates
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/monitorloom-core ./cmd/core

FROM alpine:3.21

RUN addgroup -S monitorloom && adduser -S -G monitorloom monitorloom \
    && apk add --no-cache ca-certificates wget iputils-ping traceroute libcap-utils \
    && setcap cap_net_raw+ep /usr/bin/ping || true
COPY --from=build /out/monitorloom-core /usr/local/bin/monitorloom-core
RUN setcap cap_net_raw+ep /usr/local/bin/monitorloom-core || true

USER monitorloom
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=15s --retries=4 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
ENTRYPOINT ["monitorloom-core"]
