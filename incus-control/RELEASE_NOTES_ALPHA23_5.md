# Incus Control v0.2.0-alpha.23.5

## Recovery workspace routing correction

The Recovery Center now uses its own `recovery-mode` layout state. Alpha 23.4 incorrectly applied `center-mode`, whose CSS intentionally forces the generic Operations Center to display and hides every other main workspace.

This release separates Recovery Center routing from generic Center routing and adds regression coverage for the layout mode and CSS contract.
