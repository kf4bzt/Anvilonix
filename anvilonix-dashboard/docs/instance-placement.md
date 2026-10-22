# Instance host placement

Infrastructure and Overview inventory rows show the connection and reported host.
Infrastructure has a Host selector which composes with Running / Containers / VMs.
Host keys include connection identity, so equal member names in separate clusters
remain distinct. Workspace search also matches host names. Search covers the whole
loaded inventory independently of the Infrastructure filters.

Placement comes from Control's existing instance list host projection, with no new
upstream requests. Control may use its connection name as a fallback when Incus
location is absent; this is reported placement, not proof of cluster membership.
Dashboard marks absent/invalid placement Host not reported. It does not infer
standalone topology. Options reflect hosts with instances in the loaded inventory,
not an exhaustive member list. If a selected host disappears from a refresh, the
selection remains explicit with an unavailable label and no matching instances.
Filter selections last for the page session and reset on a page reload.

Validation: 135 Dashboard tests passed. Tests cover cross-connection name collisions,
combined filtering, unknown hosts, literal search and minimal fleet projection.
Synthetic browser preview confirmed filtering and host search. No live instance
mutations were used; production evidence is in the local rollout artifacts.
