# Catalogue examples

These are fictional inputs for the plugin screenshots. They contain no live service configuration.

## Files to open in Pi Roam

- **Draw.io:** [Photo delivery](drawio/workflow.drawio) follows a batch from import through proof approval.
- **Office:** [Film lab orders](office/lab-orders.xlsx) has weekly sales, processing rates and cell comments.
- **Viewer:** [Camera](viewer/camera.glb) is a self-contained glTF model. Try **Spin** or **Wire**.

## Inputs for captures

Use the JSON files as test data, not as commands or configuration to import into a running Pi.

| Plugin | Capture input |
| --- | --- |
| Dream | Search the [offline map notes](dream/notes.json) for `tile cache`. |
| Goals | Show the [resumable upload objective](goals/upload.json) after three checkpoints. |
| Notify | Show the [delivery log](notify/deliveries.json) with one alert suppressed during quiet hours. |
| Portainer | Filter the [host snapshot](portainer/pane.json) for `prometheus` and expand the matching container. |
| PowerToys | Attach [route.png](powertoys/route.png). In the preview test transport, return **South Quay walk** with [beacon.png](powertoys/beacon.png) and **Island ferry times** with [ferry.png](powertoys/ferry.png). The example.org links are placeholders. |
| Proxmox | Show one hour of [node history](proxmox/pane.json) with I/O and network details expanded. |
| Sample counter | Start at zero and press **+1** twelve times. |
| Scheduler | Display the [three tasks](scheduler/tasks.json) without executing them. |
| Webterm | Plot [60 seconds of latency](webterm/latency.json) as an inline Kitty graphic. |

Capture the same view at twice its CSS dimensions in both schemes. Save the PNGs as `assets/screenshots/<name>.png` and `assets/screenshots/<name>-dark.png`. Link the first file from the plugin README using its absolute GitHub Pages URL. The catalogue selects the dark file automatically.
