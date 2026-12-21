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
COPY digital_twin/contracts/ digital_twin/contracts/
COPY digital_twin/model_library/compiler/ digital_twin/model_library/compiler/
COPY digital_twin/model_library/packages/ digital_twin/model_library/packages/
COPY digital_twin/simulation/ digital_twin/simulation/
COPY digital_twin/runtime/ digital_twin/runtime/
COPY data/CMakeLists.txt data/
COPY data/include/ data/include/
COPY data/src/ data/src/
COPY user_application/uam_mission/ user_application/uam_mission/
COPY user_application/apps/uam_native_demo/ user_application/apps/uam_native_demo/
COPY user_application/apps/uam_flight_runner/ user_application/apps/uam_flight_runner/
COPY user_application/apps/uam_vehicle_probe/ user_application/apps/uam_vehicle_probe/
COPY user_application/apps/drone_native/ user_application/apps/drone_native/
COPY user_application/apps/drone_conventional/ user_application/apps/drone_conventional/
RUN cmake -S . -B /build -G Ninja -DAERODT_BUILD_TESTS=OFF -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_POSITION_INDEPENDENT_CODE=ON && cmake --build /build --parallel "$BUILD_JOBS"

FROM ${BASE} AS packages
COPY project_support/deployment/dashboard/requirements.lock /tmp/
RUN python -m pip install --no-cache-dir --only-binary=:all: --require-hashes \
    --prefix=/packages -r /tmp/requirements.lock

FROM ${BASE} AS browser
COPY project_support/deployment/dashboard/browser_packages.py /browser_packages.py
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
COPY --from=native /build/bin/ project_support/build/aerodt/linux-release/bin/
COPY LICENSE NOTICE.txt ./
COPY foundation/ foundation/
COPY data/ data/
COPY digital_twin/ digital_twin/
COPY ai_eng/ ai_eng/
COPY ai_pnp/ ai_pnp/
COPY communication/ communication/
COPY user_application/ user_application/
COPY --from=browser /engine/ user_application/web/engine/
COPY --from=browser /browser_packages.py /tmp/browser_packages.py
RUN python /tmp/browser_packages.py use user_application/web && rm /tmp/browser_packages.py
USER 10001:10001
ENTRYPOINT ["python", "-m", "user_application.apps.simulation_host"]
