# The engine for a customer's own server, without its Python source
# (packaging/build-package.sh): from the server image built as usual
# (docker/Dockerfile.offline, with the customer build's app/edition.py),
#
#   - the licence check (app/licence.py, app/edition.py) and the model
#     container with its embedded vendor root (app/modelbox.py,
#     app/modelbox_root.py) compiled to machine code with Cython: nothing left
#     to read, or to edit and run;
#   - everything else compiled to bytecode, and the .py files removed.
#
#   docker build -f packaging/server.Dockerfile --build-arg BASE=ayonix-frs/server-src:TAG -t ayonix-frs/server:TAG packaging
ARG BASE
FROM ${BASE} AS build
# setuptools: Python 3.12 has no distutils, which cythonize builds with.
RUN pip install --no-cache-dir cython==3.0.11 setuptools==75.6.0
WORKDIR /app
# Built as part of the package (app/__init__.py), so its relative imports hold.
RUN cythonize -3 -q -i app/licence.py app/edition.py app/modelbox.py app/modelbox_root.py \
    && rm -f app/licence.py app/licence.c app/edition.py app/edition.c app/modelbox.py app/modelbox.c app/modelbox_root.py app/modelbox_root.c \
    && rm -rf build \
    && python3 -m compileall -q -b -j 0 app service \
    && find app service -name '*.py' -delete \
    && find app service -name '__pycache__' -prune -exec rm -rf {} + \
    && python3 -c "import app.licence, app.edition as e, app.modelbox as m; assert e.STRICT; assert app.licence.__file__.endswith('.so') and m.__file__.endswith('.so'); print('licence+modelbox compiled:', m.__file__)"

FROM ${BASE}
RUN rm -rf /app/app /app/service && pip uninstall -y cython >/dev/null 2>&1 || true
COPY --from=build /app/app /app/app
COPY --from=build /app/service /app/service
