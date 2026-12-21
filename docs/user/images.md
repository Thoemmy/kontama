# Images

## The images list

![The images page](../img/images.png)

*Images* lists the images of every host with size, age, vulnerabilities, update state and the stacks that use them. Tags of the same repository are grouped; click the arrow to see each version.

- The tabs filter by *In use*, *Unused*, *Dangling* (untagged) and *Updates available*.
- **Check updates** compares all images with their registries now.
- **Scan all** scans all images for vulnerabilities ([Security](security.md)).
- **Clean up** removes dangling images, or all unused ones. Pinned images stay.
- Tick images to remove, scan or check their signatures together.

## An image's page

![An image's page](../img/image.png)

Click an image to see:

- **Overview:** update state, vulnerabilities, origin (signature and build provenance), the containers that use it, other local versions of the repository, its packages and details such as digests, command, ports, environment and labels.
- **Layers:** each layer with its size and the command that made it.
- **Vulnerabilities** and **Packages:** the findings and packages of the last scan. *SBOM* downloads the packages as CycloneDX or SPDX.
- **History:** what happened to this image, such as pulls and scans, and who did it.

## Updates

Each host compares its images with their registry every 6 hours. A check asks the registry for the digest of each tag; Docker Hub doesn't count that as a pull. Settings → Image updates turns the automatic check off; images are then only checked with *Check updates*.

![Settings for image updates](../img/settings-image-updates.png)

| Update state | Meaning |
|---|---|
| Up to date | The local image is the newest for its tag |
| New image | A new image was published for the same tag |
| Newer version | A higher version tag exists, e.g. `1.28` when you run `1.27` |
| Major version | A new major version is out; read its release notes first |
| Built locally | Not pulled from a registry, so there is nothing to compare |
| Pinned to a digest | `image@sha256:…` never changes |
| Needs login | The registry wants a login: add one under [Registries](#registries) |

The *Update* button offers what fits: pull the new image, update the stacks that use it (pull and recreate), or switch a stack to a newer version tag. A switch changes the image in the editor, where you review and deploy it.

### Compare before updating

The update card of an image can compare the update with what you run: how much it downloads, and which vulnerabilities it fixes or adds. For that, Trivy scans the new image straight from the registry, without pulling it.

### Back up before an update

*Update* on a stack can back up the stack's volumes first: it stops the stack, saves the volumes, then starts it with the new images. If the update goes wrong, restore the backup on the [Volumes](storage.md) page.

## Pin a floating tag

`latest` and other floating tags change under you. *Find its version* on an image's update card looks for the version tag that points to the same image, such as `1.27.3` for `latest`, and can write it into the stack's compose file.

Pinned images in Settings → Scheduled jobs are something else: the [image cleanup](jobs.md) never removes them.

## Registries

![Registries](../img/settings-registries.png)

Settings → Registries logs a host in to private registries, like `docker login`. Use an access token where the registry offers one:

| Registry | Token |
|---|---|
| Docker Hub | Personal access token with read access |
| GitHub (`ghcr.io`) | Personal access token (classic) with `read:packages` |
| GitLab | Personal or deploy token with `read_registry` |
| Quay | Robot account or encrypted password |

The page also lists registries that the last update check could not read without a login.

Logins are kept in `./data/docker/config.json`, only base64-encoded unless a credential helper is set up. Anyone who can read that file can use them. To use the host's own logins instead, mount its Docker config into the container (`- /root/.docker/:/root/.docker`).
