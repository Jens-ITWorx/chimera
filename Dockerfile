FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS dependencies
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS archive-reader-builder
ARG LIBARCHIVE_COMMIT=03036ffa409a2aa1c5bbad35be2202641a040fda
ARG CHIMERA_BUILD_JOBS=2
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git build-essential cmake zlib1g-dev liblzma-dev libbz2-dev libzstd-dev liblz4-dev \
    && rm -rf /var/lib/apt/lists/*
RUN git init /src/libarchive && git -C /src/libarchive remote add origin https://github.com/libarchive/libarchive.git \
    && git -C /src/libarchive fetch --depth 1 origin "$LIBARCHIVE_COMMIT" \
    && git -C /src/libarchive checkout --detach FETCH_HEAD \
    && test "$(git -C /src/libarchive rev-parse HEAD)" = "$LIBARCHIVE_COMMIT" \
    && cmake -S /src/libarchive -B /tmp/archive-build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
       -DENABLE_TEST=OFF -DENABLE_TAR=OFF -DENABLE_CPIO=OFF -DENABLE_CAT=OFF -DENABLE_UNZIP=OFF \
       -DENABLE_OPENSSL=OFF -DENABLE_MBEDTLS=OFF -DENABLE_NETTLE=OFF -DENABLE_LIBB2=OFF -DENABLE_LIBXML2=OFF -DENABLE_EXPAT=OFF \
    && cmake --build /tmp/archive-build --parallel "$CHIMERA_BUILD_JOBS"
COPY tools/chimera-archive-reader.c /src/chimera-archive-reader.c
RUN mkdir /out && cc -std=c17 -O2 -Wall -Wextra -Werror -I/tmp/archive-build -I/src/libarchive/libarchive /src/chimera-archive-reader.c \
    /tmp/archive-build/libarchive/libarchive.a -lz -llzma -lbz2 -lzstd -llz4 -o /out/chimera-archive-reader \
    && /out/chimera-archive-reader probe

FROM ubuntu:24.04@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289 AS chimera-beacon-builder
ARG PS5_PAYLOAD_SDK_URL=https://github.com/ps5-payload-dev/sdk/releases/download/v0.41/ps5-payload-sdk.zip
ARG PS5_PAYLOAD_SDK_SHA256=ebfb0acb5260511951a80e17db41650c62d20a8caf8659a230b928dc85005984
ENV DEBIAN_FRONTEND=noninteractive PS5_PAYLOAD_SDK=/opt/ps5-payload-sdk
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl make unzip clang-18 lld-18 llvm-18 \
    && rm -rf /var/lib/apt/lists/*
RUN curl --fail --location --silent --show-error "$PS5_PAYLOAD_SDK_URL" --output /tmp/ps5-payload-sdk.zip \
    && echo "$PS5_PAYLOAD_SDK_SHA256  /tmp/ps5-payload-sdk.zip" | sha256sum --check - \
    && unzip -q /tmp/ps5-payload-sdk.zip -d /opt \
    && rm /tmp/ps5-payload-sdk.zip
COPY payloads/chimera-beacon /src/chimera-beacon
RUN make -C /src/chimera-beacon \
    && test -s /src/chimera-beacon/chimera-beacon.elf
COPY payloads/chimera-installer-boot /src/chimera-installer-boot
RUN make -C /src/chimera-installer-boot all host-test \
    && test -s /src/chimera-installer-boot/chimera-installer-boot.elf

# Offline-only qualification target; this image never starts the PS5 ELF.
FROM ubuntu:24.04@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289 AS ps5upload-rest-builder
ENV DEBIAN_FRONTEND=noninteractive PS5_PAYLOAD_SDK=/opt/sdk-v0.42
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git curl unzip python3 make clang-18 lld-18 llvm-18 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src/ps5upload
RUN git init . && git remote add origin https://github.com/phantomptr/ps5upload.git \
    && git fetch --depth 1 origin ec0e5c4e95520f2dc26c226a909dc5a95e385f41 \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = ec0e5c4e95520f2dc26c226a909dc5a95e385f41
RUN PS5_SDK_INSTALL_DIR=/opt/sdk-v0.42 bash scripts/install-ps5-sdk.sh
# Build the unchanged baseline first. Build success is not official hash parity.
RUN make -C payload ps5upload.elf && mkdir /out \
    && cp payload/ps5upload.elf /out/ps5upload-baseline.elf \
    && make -C payload clean
COPY payloads/ps5upload-rest-recovery /qualification
RUN sed -i 's/\r$//' /qualification/listener-recovery.h /qualification/test.c /qualification/upstream.patch \
    && clang-18 -std=c17 -O2 -Wall -Wextra -Werror /qualification/test.c -o /qualification/host-test \
    && /qualification/host-test \
    && git apply --check /qualification/upstream.patch \
    && git apply /qualification/upstream.patch \
    && cp /qualification/listener-recovery.h payload/include/listener-recovery.h \
    && python3 /qualification/extract-platform-test.py \
    && clang-18 -D_DEFAULT_SOURCE -std=c17 -O2 -Wall -Wextra -Werror /qualification/test-platform.c -o /qualification/platform-test \
    && /qualification/platform-test \
    && make -C payload ps5upload.elf \
    && cp payload/ps5upload.elf /out/ps5upload-chimera-rest-r1.elf \
    && make -C payload clean \
    && make -C payload ps5upload.elf \
    && cmp payload/ps5upload.elf /out/ps5upload-chimera-rest-r1.elf \
    && sha256sum /out/*.elf > /out/SHA256SUMS \
    && cat /out/SHA256SUMS

# The Chimera app for the PS5. Built without an address: Chimera adds that when it places the app.
# The script pins the SDK and zlib by SHA-256; this image never starts the app.
# It starts from the beacon stage, which already has clang 18, so the deploy host installs that once.
FROM chimera-beacon-builder AS companion-app-builder
RUN apt-get update && apt-get install -y --no-install-recommends wget xz-utils python3 file bsdextrautils \
    && rm -rf /var/lib/apt/lists/* \
    && for tool in clang clang++ ld.lld llvm-ar llvm-ranlib llvm-objcopy llvm-readelf llvm-nm; do ln -sf "/usr/bin/$tool-18" "/usr/local/bin/$tool"; done
COPY companion/ps5 /src/companion
RUN cd /src/companion && bash tools/setup-native-dependencies.sh >/dev/null && make app \
    && test -s dist/PPSA19580/eboot.bin && test -s dist/PPSA19580/sce_module/libc.prx \
    && (cd runtime && sha256sum --check --strict libc.prx.sha256) \
    && sha256sum dist/PPSA19580/eboot.bin

FROM ubuntu:22.04@sha256:f64b2ffc2f10ab8f8505aa56b2664bd846cbb9df87c7e2532e30f7667021c0e6 AS ps5-toolchain
# Bounded compiler parallelism; the deploy host builds these stages concurrently.
ARG CHIMERA_BUILD_JOBS=2
ARG PUP_UNPACKER_COMMIT=005cccc908142c35ab7280e7f9eef8d5203c21e0
ARG BDJ_SDK_COMMIT=9c48049b920514388952ea89cda13fc940ff2183
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git build-essential cmake libbsd-dev pkg-config openjdk-8-jdk-headless \
    && rm -rf /var/lib/apt/lists/*
COPY tools/chimera-process-guard.c /src/chimera-process-guard.c
RUN cc -std=c17 -O2 -Wall -Wextra -Werror -static /src/chimera-process-guard.c -o /tmp/chimera-process-guard \
    && /tmp/chimera-process-guard --self-test
RUN git init /src/ps5-pup-unpacker \
    && git -C /src/ps5-pup-unpacker remote add origin https://github.com/zecoxao/ps5-pup-unpacker.git \
    && git -C /src/ps5-pup-unpacker fetch --depth 1 origin "$PUP_UNPACKER_COMMIT" \
    && git -C /src/ps5-pup-unpacker checkout --detach FETCH_HEAD \
    && cmake -S /src/ps5-pup-unpacker -B /tmp/pup-build -DCMAKE_BUILD_TYPE=Release \
    && cmake --build /tmp/pup-build --parallel "$CHIMERA_BUILD_JOBS"
RUN git init /opt/bdj-sdk \
    && git -C /opt/bdj-sdk remote add origin https://github.com/john-tornblom/bdj-sdk.git \
    && git -C /opt/bdj-sdk fetch --depth 1 origin "$BDJ_SDK_COMMIT" \
    && git -C /opt/bdj-sdk checkout --detach FETCH_HEAD \
    && git -C /opt/bdj-sdk submodule update --init --depth 1 \
    && make -C /opt/bdj-sdk/host/src/makefs_termux \
    && make -C /opt/bdj-sdk/host/src/makefs_termux install DESTDIR=/opt/bdj-sdk/host \
    && cp -a /usr/lib/jvm/java-8-openjdk-amd64 /opt/bdj-sdk/host/jdk8

COPY tools/chimera-atomic-publish.c /src/chimera-atomic-publish.c
RUN cc -std=c17 -O2 -Wall -Wextra -Werror -static /src/chimera-atomic-publish.c -o /tmp/chimera-atomic-publish \
    && /tmp/chimera-atomic-publish --self-test

FROM mcr.microsoft.com/dotnet/sdk:10.0@sha256:72dd743782f2ae7e5476fd64f6a460045e3998dc862218b80e6944cba79a01b0 AS prospero-bridge-builder
ARG LIBPROSPEROPKG_COMMIT=9084c0e88cd8d7cd9c0b353b8b6b89f7d1cc4275
# Bounded compiler parallelism; the deploy host builds these stages concurrently.
ARG CHIMERA_BUILD_JOBS=2
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 UseSharedCompilation=false
ARG TARGETARCH
COPY tools/chimera-prospero-bridge/patches/0001-stream-large-package-assembly.patch /tmp/libprospero-streaming.patch
RUN git init /src/LibProsperoPkg \
    && git -C /src/LibProsperoPkg remote add origin https://github.com/SvenGDK/LibProsperoPkg.git \
    && git -C /src/LibProsperoPkg fetch --depth 1 origin "$LIBPROSPEROPKG_COMMIT" \
    && git -C /src/LibProsperoPkg checkout --detach FETCH_HEAD \
    && test "$(git -C /src/LibProsperoPkg rev-parse HEAD)" = "$LIBPROSPEROPKG_COMMIT" \
    && test -z "$(git -C /src/LibProsperoPkg status --porcelain)" \
    && git -C /src/LibProsperoPkg apply --check /tmp/libprospero-streaming.patch \
    && git -C /src/LibProsperoPkg apply /tmp/libprospero-streaming.patch \
    && patch_sha="$(sha256sum /tmp/libprospero-streaming.patch | cut -d ' ' -f 1)" \
    && printf '{"product":"LibProsperoPkg","version":"2.6.0","revision":"%s","remote":"https://github.com/SvenGDK/LibProsperoPkg.git","license":"GPL-3.0-or-later","patched":true,"patch":{"name":"chimera-stream-large-package-assembly-u2c24-v2","sha256":"%s","scope":"file-backed assembly, double-indirect large-file addressing and NAPS uint24 next-group bases; cryptographic primitives unchanged"}}\n' "$LIBPROSPEROPKG_COMMIT" "$patch_sha" > /src/LibProsperoPkg/CHIMERA_UPSTREAM_PROVENANCE.json \
    && rm -rf /src/LibProsperoPkg/.git
RUN dotnet build /src/LibProsperoPkg/src/LibProsperoPkg/LibProsperoPkg.csproj -c Release -maxcpucount:"$CHIMERA_BUILD_JOBS" -nodeReuse:false
COPY tools/chimera-prospero-bridge /src/chimera-prospero-bridge
RUN case "$TARGETARCH" in amd64|'') runtime_id=linux-x64 ;; arm64) runtime_id=linux-arm64 ;; *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; esac \
    && dotnet publish /src/chimera-prospero-bridge/ChimeraProsperoBridge.csproj -c Release -r "$runtime_id" --self-contained true -maxcpucount:"$CHIMERA_BUILD_JOBS" -nodeReuse:false \
       /p:PublishSingleFile=true \
       /p:LibProsperoPkgPath=/src/LibProsperoPkg/src/LibProsperoPkg/bin/Release/net10.0/LibProsperoPkg.dll \
       -o /out \
    && test -x /out/chimera-prospero-bridge \
    && /out/chimera-prospero-bridge probe --json \
    && /out/chimera-prospero-bridge self-test --json

FROM rust:1.93-bookworm@sha256:7c4ae649a84014c467d79319bbf17ce2632ae8b8be123ac2fb2ea5be46823f31 AS fpkg-cli-builder
# PLAINTEXT_NOAUTH PS5 fPKG builder (owner decision 2026-10-22): phantomptr/ps5upload ps5upload-fpkg, GPL-3.0.
ARG PS5UPLOAD_COMMIT=1dad1cfa980c8dbb3bf211e72199c58ab7ef0330
# Bounded compiler parallelism; the deploy host builds these stages concurrently.
ARG CHIMERA_BUILD_JOBS=2
RUN git init /src/ps5upload \
    && git -C /src/ps5upload remote add origin https://github.com/phantomptr/ps5upload.git \
    && git -C /src/ps5upload fetch --depth 1 origin "$PS5UPLOAD_COMMIT" \
    && git -C /src/ps5upload checkout --detach FETCH_HEAD \
    && test "$(git -C /src/ps5upload rev-parse HEAD)" = "$PS5UPLOAD_COMMIT" \
    && test -z "$(git -C /src/ps5upload status --porcelain)"
COPY tools/chimera-fpkg-cli /src/ps5upload/engine/crates/chimera-fpkg-cli
RUN CHIMERA_PS5UPLOAD_REVISION="$PS5UPLOAD_COMMIT" cargo build --locked --release --jobs "$CHIMERA_BUILD_JOBS" \
       --manifest-path /src/ps5upload/engine/crates/chimera-fpkg-cli/Cargo.toml \
    && install -D -m 0755 /src/ps5upload/engine/crates/chimera-fpkg-cli/target/release/chimera-fpkg-cli /out/chimera-fpkg-cli \
    && /out/chimera-fpkg-cli probe \
    && /out/chimera-fpkg-cli self-test \
    && mkdir -p /out-src \
    && cp -r /src/ps5upload/LICENSE /src/ps5upload/engine/crates/ps5upload-fpkg /src/ps5upload/engine/crates/ps5upload-pkg /out-src/ \
    && cp -r /src/ps5upload/engine/crates/chimera-fpkg-cli /out-src/chimera-fpkg-cli \
    && rm -rf /out-src/chimera-fpkg-cli/target

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends tini ffmpeg make rsync libbsd0 sleuthkit zlib1g liblzma5 libbz2-1.0 libzstd1 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 chimera \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin chimera
ARG CHIMERA_BUILD_ID=development
ARG CHIMERA_SOURCE_REPOSITORY=development
ARG CHIMERA_SOURCE_REVISION=development
ARG CHIMERA_SOURCE_TREE=
ARG CHIMERA_BUILD_DATE=
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=6967 CHIMERA_DATA_DIR=/data TZ=Europe/Brussels HOME=/data \
    BDJ_SDK=/opt/bdj-sdk JAVA8_HOME=/opt/bdj-sdk/host/jdk8 PUP_UNPACKER_PATH=/usr/local/bin/ps5-pup-unpacker \
    CHIMERA_BUILD_ID=${CHIMERA_BUILD_ID} CHIMERA_SOURCE_REVISION=${CHIMERA_SOURCE_REVISION} CHIMERA_SOURCE_TREE=${CHIMERA_SOURCE_TREE} CHIMERA_BUILD_DATE=${CHIMERA_BUILD_DATE}
LABEL org.opencontainers.image.title="Chimera" \
      org.opencontainers.image.source="${CHIMERA_SOURCE_REPOSITORY}" \
      org.opencontainers.image.revision="${CHIMERA_SOURCE_REVISION}" \
      org.opencontainers.image.version="${CHIMERA_BUILD_ID}" \
      org.opencontainers.image.source-tree="${CHIMERA_SOURCE_TREE}" \
      org.opencontainers.image.created="${CHIMERA_BUILD_DATE}"
ENV PATH="${JAVA8_HOME}/bin:${PATH}"
COPY --from=ps5-toolchain /tmp/pup-build/pup_unpacker /usr/local/bin/ps5-pup-unpacker
COPY --from=ps5-toolchain /tmp/chimera-process-guard /usr/local/bin/chimera-process-guard
COPY --from=ps5-toolchain /tmp/chimera-atomic-publish /usr/local/bin/chimera-atomic-publish
COPY --from=archive-reader-builder /out/chimera-archive-reader /usr/local/bin/chimera-archive-reader
COPY --from=archive-reader-builder /src/libarchive/COPYING /usr/share/licenses/chimera-archive-reader/COPYING
COPY --from=ps5-toolchain /opt/bdj-sdk /opt/bdj-sdk
COPY --from=prospero-bridge-builder /out /opt/chimera-prospero-bridge
COPY --from=prospero-bridge-builder /src/LibProsperoPkg /usr/share/src/LibProsperoPkg-9084c0e-streaming
COPY --from=fpkg-cli-builder /out /opt/chimera-fpkg-cli
COPY --from=fpkg-cli-builder /out-src /usr/share/src/ps5upload-fpkg-1dad1cf
COPY --from=ps5upload-rest-builder /src/ps5upload/payload /usr/share/src/ps5upload-rest-r1/payload
COPY --from=ps5upload-rest-builder /src/ps5upload/LICENSE /usr/share/src/ps5upload-rest-r1/LICENSE
COPY --from=ps5upload-rest-builder /src/ps5upload/scripts /usr/share/src/ps5upload-rest-r1/scripts
COPY payloads/ps5upload-rest-recovery /usr/share/src/ps5upload-rest-r1/chimera
COPY payloads/chimera-installer-boot/boot.c payloads/chimera-installer-boot/boot.h payloads/chimera-installer-boot/main.c payloads/chimera-installer-boot/Makefile /app/payloads/chimera-installer-boot/
COPY payloads/chimera-beacon/sha256.c payloads/chimera-beacon/sha256.h /app/payloads/chimera-beacon/
COPY --from=dependencies --chown=chimera:chimera /app/node_modules ./node_modules
COPY --chown=chimera:chimera package.json package-lock.json server.js ./
COPY --chown=chimera:chimera src ./src
COPY --chown=chimera:chimera vendor ./vendor
COPY --chown=chimera:chimera data ./data
COPY --chown=chimera:chimera assets ./assets
COPY --chown=chimera:chimera PSNotifyModule ./PSNotifyModule
COPY --chown=chimera:chimera renderer ./renderer
COPY --chown=chimera:chimera remote-play-worker ./remote-play-worker
COPY --chown=chimera:chimera build ./build
COPY --from=chimera-beacon-builder --chown=chimera:chimera /src/chimera-beacon/chimera-beacon.elf /app/build/payloads/chimera-beacon.elf
COPY --from=chimera-beacon-builder --chown=chimera:chimera /src/chimera-beacon/chimera-beacon.elf.json /app/build/payloads/chimera-beacon.elf.json
COPY --from=chimera-beacon-builder --chown=chimera:chimera /src/chimera-installer-boot/chimera-installer-boot.elf /app/build/payloads/chimera-installer-boot.elf
COPY --from=chimera-beacon-builder --chown=chimera:chimera /src/chimera-installer-boot/chimera-installer-boot.elf.json /app/build/payloads/chimera-installer-boot.elf.json
COPY --from=ps5upload-rest-builder --chown=chimera:chimera /out/ps5upload-chimera-rest-r1.elf /app/build/payloads/ps5upload-chimera-rest-r1.elf
COPY --from=companion-app-builder --chown=chimera:chimera /src/companion/dist/PPSA19580 /app/build/companion/PPSA19580
COPY companion/ps5 /usr/share/src/chimera-companion
RUN echo "7e2546683b204edf6e0a57141f4ed1f709381a2aa9331f997eeece3d4186b22e  /app/build/payloads/ps5upload-chimera-rest-r1.elf" | sha256sum --check - \
    && echo "38d2a99053c744c085a606511814ec1bb25923e278b288be5945dbff32a55ae0  /app/build/payloads/chimera-installer-boot.elf" | sha256sum --check - \
    && node -e "require('./src/services/ps5upload-native-boot').readNativeBuild()"
COPY --chown=chimera:chimera docker ./docker
# The ps5upload diagnostics come from the private payload repository (payloads.lock).
# Without them the build continues; when present, both must match their pins.
RUN mkdir -p /data && chown chimera:chimera /data \
    && echo "79328260be2a13180509effaad57c835cc8f4a2510f9fb0bac4ab16d0cd6da7a  /app/assets/ps5-controls/a8/UP9000-CHIM00001_00-A8CONTROL0000001-A0100-V0100.pkg" | sha256sum --check - \
    && echo "1e47f078e1dca9815e85a3f175409ae4eac042d1b76ad409f25a5e35b0c70889  /app/assets/ps5-controls/a9/UP9000-CHIM00002_00-A9CONTROL0000002-A0100-V0100.pkg" | sha256sum --check - \
    && echo "af66219c869b8e29782479db3f239d6ae2b91f78dcd9dff6b94a115b1e67343e  /app/assets/ps5-controls/a10/UP9000-CHIM00003_00-A10CONTROL000003-A0100-V0100.pkg" | sha256sum --check - \
    && chown root:root /app/assets/ps5-controls/a8/UP9000-CHIM00001_00-A8CONTROL0000001-A0100-V0100.pkg /app/assets/ps5-controls/a9/UP9000-CHIM00002_00-A9CONTROL0000002-A0100-V0100.pkg /app/assets/ps5-controls/a10/UP9000-CHIM00003_00-A10CONTROL000003-A0100-V0100.pkg \
    && chmod 0444 /app/assets/ps5-controls/a8/UP9000-CHIM00001_00-A8CONTROL0000001-A0100-V0100.pkg /app/assets/ps5-controls/a9/UP9000-CHIM00002_00-A9CONTROL0000002-A0100-V0100.pkg /app/assets/ps5-controls/a10/UP9000-CHIM00003_00-A10CONTROL000003-A0100-V0100.pkg \
    && if [ -e /app/assets/ps5-diagnostics/a10/ps5upload-engine ] || [ -e /app/assets/ps5-diagnostics/a10/ps5upload.elf ]; then \
         echo "9d71b5088e06ba93f818e7f6d61a2e3cc510300d37145da736c7f7ce3348a0b4  /app/assets/ps5-diagnostics/a10/ps5upload-engine" | sha256sum --check - \
         && echo "99e17c7e1bc947e2a5f0d22f9c855305e5a8c9a48031a561981c42922bc7074e  /app/assets/ps5-diagnostics/a10/ps5upload.elf" | sha256sum --check - \
         && chown root:root /app/assets/ps5-diagnostics/a10/ps5upload-engine /app/assets/ps5-diagnostics/a10/ps5upload.elf \
         && chmod 0444 /app/assets/ps5-diagnostics/a10/ps5upload.elf \
         && chmod 0555 /app/assets/ps5-diagnostics/a10/ps5upload-engine; \
       fi \
    && chown root:root /usr/local/bin/chimera-process-guard \
    && chmod 0555 /usr/local/bin/chimera-process-guard \
    && chown root:root /usr/local/bin/chimera-archive-reader \
    && chmod 0555 /usr/local/bin/chimera-archive-reader \
    && /usr/local/bin/chimera-archive-reader probe \
    && chown root:root /usr/local/bin/chimera-atomic-publish \
    && chmod 0555 /usr/local/bin/chimera-atomic-publish \
    && chmod +x /app/docker/entrypoint.sh /usr/local/bin/ps5-pup-unpacker /opt/chimera-prospero-bridge/chimera-prospero-bridge
USER 10001:10001
COPY --from=prospero-bridge-builder /src/chimera-prospero-bridge/tests/backup-converter.test.cjs /opt/chimera-prospero-bridge/tests/backup-converter.test.cjs
RUN /opt/chimera-prospero-bridge/chimera-prospero-bridge probe --json \
    && CHIMERA_PROSPERO_TEST_EXECUTABLE=/opt/chimera-prospero-bridge/chimera-prospero-bridge \
       CHIMERA_PROSPERO_TEST_ASSETS=/usr/share/src/LibProsperoPkg-9084c0e-streaming/src/HomebrewTest \
       node --test /opt/chimera-prospero-bridge/tests/backup-converter.test.cjs
EXPOSE 6967
VOLUME ["/data"]
ENTRYPOINT ["/usr/bin/tini", "--", "/app/docker/entrypoint.sh"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node", "/app/docker/healthcheck.js"]
