"""What this build of the engine is.

A customer package (packaging/build-package.sh) writes its own copy of this
file before it compiles the engine: STRICT = True there, and BUILD_TIME the
moment the package was built. Nothing at run time changes them.

STRICT: every request but the health check needs a valid licence for this
machine (app/licence.py), and the licence's public key cannot be replaced.
BUILD_TIME: no clock this engine trusts reads earlier (seconds since 1970).
"""
STRICT = False
BUILD_TIME = 0.0
