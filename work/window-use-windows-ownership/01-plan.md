# Windows shared-service ownership

Approved scope: prevent duplicate packaged Windows services in one user/session/desktop, preserve isolated desktop identities, and retire the currently duplicated legacy owner only with verified cleanup. Unix discovery and service admission remain unchanged.

Observed: two 0.2.2 hosts with identical payload hashes, different registry directories and live authenticated endpoints. Both reported zero active calls and sessions at the read-only observation. The original alternate-directory input is unknown.

Implementation: retain the compatible default registry, reject an inconsistent inherited path, and claim an independent OS owner pipe before permission initialization. Release it after verified drain. Existing binaries lack this claim; source changes do not retire them. Do not overwrite installed archives or stop unmatched processes.

Verification: Windows shared-service suite passed (7 pass, 1 Unix-only skip, exit 0). This exercises real IPC, different registries, same-scope rejection, distinct-scope admission and release after close, alongside existing drain and takeover coverage. Packaged and installed acceptance remain separate.
