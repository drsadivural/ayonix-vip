"""Build-injected vendor model root. Empty in the repository; customer builds
(packaging/build-package.sh) write the real 32-byte root here as hex before
Cython-compiling, so the shipped engine can unlock shared-mode .AyonixMLW
files. Empty means fall back to the development root (dev/test only)."""

ROOT_HEX = ""
