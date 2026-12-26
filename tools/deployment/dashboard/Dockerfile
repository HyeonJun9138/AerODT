# Build at the repository root with this file and its adjacent ignore list.
ARG BASE=python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
# What the C++ build reads, picked out of the program: C++ is compiled again only when one of these files has changed.
FROM ${BASE} AS native_sources
WORKDIR /src
RUN --mount=type=bind,target=/context cd /context && \
    find CMakeLists.txt foundation engine models data communication visualization intelligence solutions platform/server third_party -type f \
      \( -name CMakeLists.txt -o -name '*.cmake' -o -name '*.cpp' -o -name '*.hpp' -o -name '*.h' -o -name '*.inc' \
         -o -path 'models/compiler/*.py' -o -path 'models/packages/*.json' -o -path 'models/packages/*.jsonc' \
         -o -path 'platform/server/simulation_host/release.py' \) -print0 | \
    tar --null --files-from=- -cf - | tar -xf - -C /src

FROM ${BASE} AS native
ARG BUILD_JOBS=4
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    apt-get update && apt-get install -y --no-install-recommends g++ cmake ninja-build && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY --from=native_sources /src/ .
# The flight models and the extension module for the Python of this image.
RUN cmake -S . -B /build -G Ninja -DAERODT_BUILD_TESTS=OFF -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_POSITION_INDEPENDENT_CODE=ON && cmake --build /build --parallel "$BUILD_JOBS" && \
    mv /build/bin/python/aerodt_native.*.so /build/bin/python/aerodt_native.so

FROM ${BASE} AS packages
COPY tools/deployment/dashboard/requirements.lock /tmp/
RUN python -m pip install --no-cache-dir --only-binary=:all: --require-hashes \
    --prefix=/packages -r /tmp/requirements.lock

FROM ${BASE} AS browser
COPY tools/deployment/dashboard/browser_packages.py /browser_packages.py
RUN python /browser_packages.py install /engine

FROM ${BASE} AS dashboard
ENV PYTHONPATH=/opt/aerodt/platform PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUTF8=1 HOME=/tmp PLAYWRIGHT_BROWSERS_PATH=/opt/chromium \
    OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
WORKDIR /opt/aerodt
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    apt-get update && apt-get install -y --no-install-recommends libgomp1 libatomic1 && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd -g 10001 aerodt && useradd -M -u 10001 -g aerodt -s /usr/sbin/nologin aerodt && \
    install -d -o 10001 -g 10001 -m 0750 data/workspace /run/aerodt /var/lib/aerodt
COPY --from=packages /packages/ /usr/local/
RUN python -m playwright install --with-deps --only-shell chromium && \
    apt-get install -y --no-install-recommends fonts-noto-cjk && \
    rm -rf /var/lib/apt/lists/* && chmod -R a+rX /opt/chromium
# Headless ANGLE can use the host GPU via EGL (WSL2) or Vulkan (Linux).
RUN apt-get update && apt-get install -y --no-install-recommends libegl1 libegl-mesa0 libgles2 libvulkan1 && \
    rm -rf /var/lib/apt/lists/*
# Outside data/workspace: the volume of an operator lies over that folder and would keep the libraries of its first image.
COPY --from=native /build/bin/ native/
ENV AERODT_NATIVE_LIBRARY=/opt/aerodt/native/python/aerodt_native.so \
    AERODT_NATIVE_MODEL_DIRECTORY=/opt/aerodt/native
RUN for file in "$AERODT_NATIVE_LIBRARY" native/aerodt_uam_flight_runner_v2 native/aerodt_uam_flight_runner_conventional1600 \
      native/libaerodt_uam_pilot_conventional1600.so native/libaerodt_uam_manual_conventional1600.so; do test -f "$file" || { echo "not built: $file"; exit 1; }; done
COPY LICENSE NOTICE.txt ./
COPY foundation/ foundation/
COPY data/ data/
COPY engine/ engine/
COPY models/ models/
COPY visualization/ visualization/
COPY intelligence/ intelligence/
COPY communication/ communication/
COPY solutions/ solutions/
COPY platform/modules/ platform/modules/
COPY platform/server/ platform/server/
COPY platform/web/ platform/web/
COPY configs/ configs/
COPY --from=browser /engine/ platform/web/engine/
COPY --from=browser /browser_packages.py /tmp/browser_packages.py
RUN python /tmp/browser_packages.py use platform/web && rm /tmp/browser_packages.py
USER 10001:10001
ENTRYPOINT ["python", "-m", "server.simulation_host"]
