# Build at the repository root with this file and its adjacent ignore list.
ARG BASE=python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
FROM ${BASE} AS native
ARG BUILD_JOBS=4
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    apt-get update && apt-get install -y --no-install-recommends g++ cmake ninja-build && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY CMakeLists.txt .
COPY foundation/ foundation/
COPY engine/contracts/ engine/contracts/
COPY models/compiler/ models/compiler/
COPY models/packages/ models/packages/
COPY engine/simulation/ engine/simulation/
COPY engine/runtime/ engine/runtime/
COPY data/CMakeLists.txt data/
COPY data/include/ data/include/
COPY data/src/ data/src/
COPY solutions/aam/integrated_operations/mission/ solutions/aam/integrated_operations/mission/
COPY platform/server/simulation_host/release.py platform/server/simulation_host/release.py
COPY platform/server/uam_native_demo/ platform/server/uam_native_demo/
COPY platform/server/uam_flight_runner/ platform/server/uam_flight_runner/
COPY platform/server/uam_vehicle_probe/ platform/server/uam_vehicle_probe/
COPY platform/server/drone_native/ platform/server/drone_native/
COPY platform/server/drone_conventional/ platform/server/drone_conventional/
RUN cmake -S . -B /build -G Ninja -DAERODT_BUILD_TESTS=OFF -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_POSITION_INDEPENDENT_CODE=ON && cmake --build /build --parallel "$BUILD_JOBS"

FROM ${BASE} AS packages
COPY tools/deployment/dashboard/requirements.lock /tmp/
RUN python -m pip install --no-cache-dir --only-binary=:all: --require-hashes \
    --prefix=/packages -r /tmp/requirements.lock

FROM ${BASE} AS browser
COPY tools/deployment/dashboard/browser_packages.py /browser_packages.py
RUN python /browser_packages.py install /engine

FROM ${BASE} AS dashboard
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUTF8=1 HOME=/tmp PLAYWRIGHT_BROWSERS_PATH=/opt/chromium \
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
COPY --from=native /build/bin/ data/workspace/build/aerodt/linux-release/bin/
COPY LICENSE NOTICE.txt ./
COPY foundation/ foundation/
COPY data/ data/
COPY digital_twin/ digital_twin/
COPY engine/ engine/
COPY models/ models/
COPY visualization/ visualization/
COPY intelligence/ intelligence/
COPY ai_pnp/ ai_pnp/
COPY communication/ communication/
COPY user_application/ user_application/
COPY solutions/ solutions/
COPY platform/modules/ platform/modules/
COPY platform/server/ platform/server/
COPY platform/web/ platform/web/
COPY configs/ configs/
COPY --from=browser /engine/ platform/web/engine/
COPY --from=browser /browser_packages.py /tmp/browser_packages.py
RUN python /tmp/browser_packages.py use platform/web && rm /tmp/browser_packages.py
USER 10001:10001
ENTRYPOINT ["python", "-m", "user_application.apps.simulation_host"]
