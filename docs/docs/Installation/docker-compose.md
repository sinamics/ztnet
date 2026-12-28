---
id: docker-compose
title: Docker Compose
slug: /installation/docker-compose
description: Docker Compose installation instructions for ZTNET
sidebar_position: 1
---

## System Requirements

Your system should meet the following minimum requirements:

- **Memory**: 1GB of RAM
- **CPU**: 1 Core

<center>
  <iframe width="560" height="315" src="https://www.youtube.com/embed/itzkpfBC58w?si=nYEKfTajRoKX4UWn" title="YouTube video player" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
</center>

# Install Docker
Docker is a containerization platform that allows you to quickly build, test, and deploy applications as portable, self-sufficient containers that can virtually run everywhere.

https://github.com/docker/docker-install
```bash
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
```

# Docker Compose
### Services
- **Postgres**: Database. Needs a unique `POSTGRES_PASSWORD`, see [Setup](#setup).
- **ZeroTier**: Zerotier Docker service.
- **ZTNET**: Main app, depends on both `postgres` and `zerotier`.

### Setup

:::warning IMPORTANT

Change the **NEXTAUTH_URL** environment variable to the canonical URL or IP of your site.
**Example:**
- If your server's IP address is 192.168.1.100, set NEXTAUTH_URL to `http://192.168.1.100:3000`.
- If you have a domain name, use it in place of the IP address.
- If you access ZTNET directly on a custom published port, include that port in `NEXTAUTH_URL`.
  For example, with `ZTNET_LISTEN=8080`, use `http://localhost:8080` when signing in from the host.
  A port mismatch can cause an `Invalid origin` error.
- If you are using the HTTPS reverse proxy (Caddy) section below, **NEXTAUTH_URL must use `https://`**
  (e.g. `https://<YOUR-PUBLIC-HOST-NAME>`, no port), matching the scheme your browser actually connects with.
  A scheme mismatch (`http://` vs `https://`) will cause Better Auth to reject login requests with an
  `Invalid origin` error.
:::

:::warning IMPORTANT

**NEXTAUTH_SECRET** must be a unique random value for your install. It signs logins and tokens, so a value copied from an example would let others forge them.
Create it once in a `.env` file next to `docker-compose.yml`. Docker Compose reads that file automatically and refuses to start without it.
```bash
echo "NEXTAUTH_SECRET=$(openssl rand -hex 32)" >> .env
```
:::

:::warning IMPORTANT

**POSTGRES_PASSWORD** is the database password. For a new install, create a unique one in the same `.env` file before the first start:
```bash
echo "POSTGRES_PASSWORD=$(openssl rand -hex 32)" >> .env
```
PostgreSQL only reads it when it creates the database. For an existing install, keep the current password, see [Updating](#updating-ztnet-application).
:::


```yml title="Create a docker-compose.yml file and populate it as follows:"
services:
  postgres:
    image: postgres:15.20-alpine
    container_name: postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: postgres
      # !! Important !! Create a unique password once, before the first start, in a .env file next to this file:
      #   echo "POSTGRES_PASSWORD=$(openssl rand -hex 32)" >> .env
      # Updating an existing install? Keep the password you already use, see https://ztnet.network/installation/docker-compose
      POSTGRES_PASSWORD: "${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in a .env file next to docker-compose.yml. Existing install: use its current password (postgres if you never changed it), see https://ztnet.network/installation/docker-compose}"
      POSTGRES_DB: ztnet
    volumes:
      - postgres-data:/var/lib/postgresql/data
    networks:
      - app-network

  zerotier:
    image: sinamics/zerotier:1.14.2
    hostname: zerotier
    container_name: zerotier
    restart: unless-stopped
    volumes:
      - zerotier:/var/lib/zerotier-one
    cap_add:
      - NET_ADMIN
      - SYS_ADMIN
    devices:
      - /dev/net/tun:/dev/net/tun
    networks:
      - app-network
    ports:
      - "9993:9993/udp"
    environment:
      - ZT_OVERRIDE_LOCAL_CONF=true
      - ZT_ALLOW_MANAGEMENT_FROM=172.31.255.0/29

  ztnet:
    image: sinamics/ztnet:latest
    container_name: ztnet
    working_dir: /app
    volumes:
      - zerotier:/var/lib/zerotier-one
    restart: unless-stopped
    ports:
      # Port 3000 is plain HTTP and open on every network interface by default.
      # To allow only this host, for example behind an HTTPS reverse proxy, add this line to the .env file:
      #   ZTNET_LISTEN=127.0.0.1:3000
      - "${ZTNET_LISTEN:-3000}:3000"
    environment:
      POSTGRES_HOST: postgres
      POSTGRES_PORT: 5432
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}" # Same value as in the postgres service
      POSTGRES_DB: ztnet
      NEXTAUTH_URL: "http://localhost:3000" # !! Important !! Set the NEXTAUTH_URL environment variable to the canonical URL or IP of your site with port 3000
      # !! Important !! NEXTAUTH_SECRET must be a unique random value. Create it once in a .env file next to this file:
      #   echo "NEXTAUTH_SECRET=$(openssl rand -hex 32)" >> .env
      # Updating an existing install? Keep the secret you already use, see https://ztnet.network/installation/docker-compose
      NEXTAUTH_SECRET: "${NEXTAUTH_SECRET:?Set NEXTAUTH_SECRET in a .env file next to docker-compose.yml, see https://ztnet.network/installation/docker-compose}"
      NEXTAUTH_URL_INTERNAL: "http://ztnet:3000" # Internal NextAuth URL for 'ztnet' container on port 3000. Do not change unless modifying container name.
    networks:
      - app-network
    links:
      - postgres
    depends_on:
      - postgres
      - zerotier
    # ZTNET runs as root to read the ZeroTier key, but only with the rights it needs:
    # DAC_OVERRIDE lets ZTNET access the ZeroTier files and write .env at startup.
    # CHOWN and FOWNER let it set the owner and mode of files during restore.
    cap_drop:
      - ALL
    cap_add:
      - CHOWN
      - DAC_OVERRIDE
      - FOWNER

  ############################################################################
  #                                                                          #
  # Uncomment the section below to enable HTTPS reverse proxy with Caddy.    #
  #                                                                          #
  # Steps:                                                                   #
  # 1. Replace <YOUR-PUBLIC-HOST-NAME> with your actual public domain name.  #
  # 2. Uncomment the caddy_data volume definition in the volumes section.    #
  # 3. Set NEXTAUTH_URL to https://<YOUR-PUBLIC-HOST-NAME>, without a port.  #
  # 4. Add ZTNET_LISTEN=127.0.0.1:3000 to .env to close the HTTP port.       #
  #                                                                          #
  ############################################################################

  # https-proxy:
  #   image: caddy:latest
  #   container_name: ztnet-https-proxy
  #   restart: unless-stopped
  #   depends_on:
  #     - ztnet
  #   command: caddy reverse-proxy --from <YOUR-PUBLIC-HOST-NAME> --to ztnet:3000
  #   volumes:
  #     - caddy_data:/data
  #   networks:
  #     - app-network
  #   links:
  #     - ztnet
  #   ports:
  #     - "80:80"
  #     - "443:443"

volumes:
  zerotier:
  postgres-data:
  # caddy_data:

networks:
  app-network:
    driver: bridge
    ipam:
      driver: default
      config:
        - subnet: 172.31.255.0/29
```

Instead of copy the docker-compose.yml file, you can also download it directly from the repository:
```bash
wget -O docker-compose.yml https://raw.githubusercontent.com/sinamics/ztnet/main/docker-compose.yml
```

To change the `NEXTAUTH_URL` in docker-compose.yml, you can use this command that will set the default server ip:
```bash
sed -i "s|http://localhost:3000|http://$(hostname -I | cut -d' ' -f1):3000|" docker-compose.yml
```

Before the first start, create the `.env` file with your `NEXTAUTH_SECRET` and `POSTGRES_PASSWORD` as described in [Setup](#setup).

To launch ZTNET, execute the following command in your `docker-compose.yml` directory:
```bash
docker compose up -d
```

This action pulls necessary images, initializes the containers, and activates the services.
Visit `http://localhost:3000` to access the ZTNET web interface.

### Restrict port 3000 to this host
Port 3000 serves plain HTTP and is open on every network interface by default, so sign-in data is not encrypted on the way to the server. If you use an HTTPS reverse proxy on the same host, or only open ZTNET from the host itself, add this line to `.env`:
```bash
ZTNET_LISTEN=127.0.0.1:3000
```
Run `docker compose up -d` and check with `docker compose ps` that the `ztnet` service shows `127.0.0.1:3000->3000/tcp`. If it still shows `0.0.0.0:3000`, your `docker-compose.yml` is older than this option: change `3000:3000` under `ports` to `127.0.0.1:3000:3000` instead.

The Caddy section in `docker-compose.yml` keeps working, because Caddy reaches ZTNET over the internal container network. Other computers can then only use the HTTPS address. To open the port again, remove the line and run `docker compose up -d`.

### ⚠️ NOTE
The first registered user automatically gains admin privileges.
As an administrator, you possess unique capabilities not available to regular users. This includes the ability to view all registered accounts on the controller.

Please note that while admins have visibility over registered accounts, they **cannot** interact with or modify other users' networks directly. Each network's configuration and data remain exclusive to the respective user account, maintaining privacy and security for all users.

## Updating ZTNET application
To update ZTNET, pull the latest image and restart the container.

If you are updating from a earlier version, make sure you set the `NEXTAUTH_URL` environment variable to the canonical URL or IP of your site.
See Note above for more information about [Installation Setup](/installation/docker-compose#setup)
```bash
docker compose pull
docker compose up -d
```

Keep your existing `NEXTAUTH_SECRET` when updating. Changing it signs every user out and invalidates two factor authentication and API tokens.
If you replace your `docker-compose.yml` with the current version and your install used the old example value, add `NEXTAUTH_SECRET=random_secret` to `.env` so it keeps working. Moving to a unique secret is still recommended once you can accept users signing in again and setting up two factor authentication and API tokens again.

These commands do not change the PostgreSQL version, because its image tag is fixed. To get its security fixes on an existing install, [create a backup](/usage/backup-restore), set the `postgres` image in your `docker-compose.yml` to the version shown above and run the same two commands. Stay on version 15: a newer major version cannot start with the existing data folder.

The ZeroTier image is now `sinamics/zerotier:1.14.2`. It has the same ZeroTier version as `zyclonite/zerotier:1.14.2`, on an Alpine release that still gets security updates. If your `docker-compose.yml` uses the old image, change the `image` line of the `zerotier` service to `sinamics/zerotier:1.14.2` and run the same two commands. Your networks and devices are kept.

Keep your existing `POSTGRES_PASSWORD` too. If you replace your `docker-compose.yml` with the current version, first add the password from your old file to `.env`, for example `POSTGRES_PASSWORD=postgres` if you never changed it. A different value does not change the database password, it only stops ZTNET from connecting.

If you limited port 3000 to `127.0.0.1` in your old `docker-compose.yml`, add `ZTNET_LISTEN=127.0.0.1:3000` to `.env` before you replace the file. Otherwise the port opens again.

### Change the database password
1. Set the new password in the database. Generate one with `openssl rand -hex 32` and paste it when asked:
   ```bash
   docker compose exec postgres psql -U postgres -c '\password postgres'
   ```
2. Set `POSTGRES_PASSWORD` in `.env` to the same value.
3. Restart with the new password:
   ```bash
   docker compose up -d
   ```

If the ZTNET log repeats `password authentication failed` and `Postgres is unavailable - sleeping`, the two values differ. Run step 1 again with the password from `.env`. Your data is not affected.

## Application Logs
To view the ZTNET server logs:
```bash
docker compose logs -f ztnet
```

## Ztnet Environment Variables
See [Environment Variables](/installation/options#environment-variables) for more information.
