# Incus Control 0.2.0-alpha.4

This release adds a full log workspace directly to the instance details drawer.

## Highlights

- Browse console and Incus log-file sources
- Refresh buffered console output
- Follow live console output through WebSockets
- Filter visible lines without changing the source data
- Download the current log buffer as a text file
- Automatic connection cleanup when leaving the log workspace

## Validation

- Frontend JavaScript syntax validation: passed
- Automated Node.js test suite: 55 dependency-free tests passed; 14 API tests could not start because `supertest` is not installed in this build environment
