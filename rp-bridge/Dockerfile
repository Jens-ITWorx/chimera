# chimera-rp-bridge: Remote Play for owner-enabled Claude control of the PS5.
# Build this image on a workstation or CI runner and pull it on the server: full image builds on a small home server have run
# it out of memory before. The core links libchiaki (AGPL-3.0) from a pinned chiaki-ng commit.
#
#   docker build -t chimera-rp-bridge:1.2.0 rp-bridge
#
# Both stages use Debian trixie, so the shared libraries copied from the build stage match the
# runtime's glibc.

FROM debian:trixie-slim AS build
ARG CHIAKI_COMMIT=43728af2e639fecb8a7af1cd68c29820a40de973
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates git build-essential cmake pkg-config python3 python3-protobuf protobuf-compiler \
      libssl-dev libavcodec-dev libavformat-dev libavutil-dev libswscale-dev libjson-c-dev libminiupnpc-dev libevent-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
# libchiaki needs curl with WebSocket support, which chiaki-ng builds from its own submodule.
RUN git clone https://github.com/streetpea/chiaki-ng.git chiaki-ng \
    && cd chiaki-ng && git checkout "$CHIAKI_COMMIT" \
    && git submodule update --init --depth 1 third-party/nanopb third-party/jerasure third-party/gf-complete third-party/curl
COPY core /src/chiaki-ng/chimera-core
RUN cd chiaki-ng && echo 'add_subdirectory(chimera-core)' >> CMakeLists.txt \
    && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
         -DCHIAKI_ENABLE_GUI=OFF -DCHIAKI_ENABLE_CLI=OFF -DCHIAKI_ENABLE_TESTS=OFF \
         -DCHIAKI_ENABLE_FFMPEG_DECODER=ON -DCHIAKI_ENABLE_PI_DECODER=OFF \
         -DCHIAKI_LIB_ENABLE_OPUS=OFF -DCHIAKI_ENABLE_SPEEX=OFF \
         -DCHIAKI_ENABLE_SETSU=OFF -DCHIAKI_ENABLE_STEAMDECK_NATIVE=OFF -DCHIAKI_ENABLE_STEAM_SHORTCUT=OFF \
    && cmake --build build --target chimera-rp-core -j4 \
    && install -m 0755 build/chimera-core/chimera-rp-core /usr/local/bin/chimera-rp-core
# Collect the shared libraries the core needs, apart from glibc itself, for the runtime stage.
RUN mkdir -p /opt/rp-lib \
    && ldd /usr/local/bin/chimera-rp-core | awk '/=> \// { print $3 }' \
       | grep -vE '/(libc|libm|libpthread|libdl|librt|ld-linux[^/]*)\.so' \
       | xargs -r cp -L -t /opt/rp-lib

FROM node:24-trixie-slim
COPY --from=build /usr/local/bin/chimera-rp-core /usr/local/bin/chimera-rp-core
COPY --from=build /opt/rp-lib /opt/rp-lib
ENV LD_LIBRARY_PATH=/opt/rp-lib
WORKDIR /app
COPY package.json bridge.js envelope.js png.js LICENSE.md ./
USER node
ENV RP_CORE=/usr/local/bin/chimera-rp-core RP_FRAME_DIR=/run/rp
CMD ["node", "bridge.js"]
