# Privacy and distribution
The source package is staged from code, documentation, tests, third-party notices and bundled sample assets. Never distribute the Windows profile or application data directory. Session records are protected with Windows DPAPI for the current user. Watch history and preferences may remain in local SQLite and are not covered by that session protection. Portable mode also uses local user data.

The shared client APP_KEY and group identifiers inherited from upstream remain visible to recipients. These are separate from user authentication. Verify third-party distribution rights before publication. Review diagnostics before sharing. The offline test credentials are synthetic. This is a packaging review, not a full security certification.
