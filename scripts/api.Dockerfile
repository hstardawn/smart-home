# syntax=docker/dockerfile:1

FROM golang:1.26-alpine AS build
WORKDIR /app
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 go build -trimpath -o /server ./cmd/server

FROM golang:1.26-alpine AS probe
WORKDIR /probe
COPY scripts/healthcheck.go ./healthcheck.go
RUN CGO_ENABLED=0 go build -trimpath -o /healthcheck ./healthcheck.go

FROM scratch
COPY --from=build /server /server
COPY --from=probe /healthcheck /healthcheck
USER 65532
ENTRYPOINT ["/server"]
