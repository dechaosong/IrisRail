#!/bin/sh
# OneAuth uses macOS services independently of Chromium's --use-mock-keychain.
# Apply this restriction to the disposable test browser and its children only.
exec /usr/bin/sandbox-exec -p '(version 1)
(allow default)
(deny network-outbound (remote ip "*:*"))
(allow network-outbound (remote ip "localhost:*"))
(deny mach-lookup
  (global-name "com.apple.authd")
  (global-name "com.apple.securityd.xpc")
  (global-name "com.apple.SecurityServer"))' \
  "${IRISRAIL_TEST_EDGE:-/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge}" "$@"
