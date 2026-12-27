# ZeroTier 1.14.2 on a supported Alpine release. The binary is the unmodified one
# from zyclonite/zerotier:1.14.2, whose own base image no longer gets security updates.
FROM zyclonite/zerotier:1.14.2@sha256:ef844aacf01a5aae253110e217fa91e35720a156053345a8c762cba4b31792be AS zerotier

FROM alpine:3.25

LABEL org.opencontainers.image.title="zerotier" \
      org.opencontainers.image.version="1.14.2" \
      org.opencontainers.image.source="https://github.com/sinamics/ztnet"

RUN apk upgrade --no-cache \
  && apk add --no-cache libstdc++

COPY --from=zerotier /usr/sbin/zerotier-one /usr/sbin/entrypoint.sh /usr/sbin/

ADD --checksum=sha256:9829732b1235263c7e85cfbb8cf794fab5b29467a30564c034028a1060d779e9 \
    https://raw.githubusercontent.com/zerotier/ZeroTierOne/1.14.2/LICENSE.txt /usr/share/licenses/zerotier/LICENSE.txt
ADD --checksum=sha256:95c90ab3b677d7cfd4fb105767839872c0b1a05b3d6e064a5ff4cf7c8037f798 \
    https://raw.githubusercontent.com/zyclonite/zerotier-docker/1.14.2/LICENSE /usr/share/licenses/zerotier-docker/LICENSE

# zerotier-one -v fails the build if the binary does not run on this Alpine release
RUN mkdir -p /var/lib/zerotier-one \
  && ln -s zerotier-one /usr/sbin/zerotier-cli \
  && ln -s zerotier-one /usr/sbin/zerotier-idtool \
  && zerotier-one -v

EXPOSE 9993/udp

ENTRYPOINT ["entrypoint.sh"]

CMD ["-U"]
