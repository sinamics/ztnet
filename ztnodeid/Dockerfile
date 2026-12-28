#####
#
# Generate mkworld binaries
#
# The files in build/ are the unmodified output of this command. The build is
# reproducible, so running it again on the same source gives identical files:
# docker buildx build --platform linux/amd64,linux/arm64,freebsd/amd64 --target export-stage -o type=local,dest=./build .
######

# BUILD GO UTILS
FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm AS gobuilder
ARG TARGETOS TARGETARCH
WORKDIR /buildsrc
COPY . /buildsrc

ENV CGO_ENABLED=0
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH go build -ldflags='-s -w' -trimpath -o binaries/ztmkworld cmd/mkworld/main.go

FROM scratch AS export-stage
COPY --from=gobuilder /buildsrc/binaries .