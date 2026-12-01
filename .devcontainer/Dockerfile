# Base image must match the JupyterLab version used by the JS/Python deps
# (package.json: @jupyterlab/* ^4.6.6, pyproject.toml: jupyterlab>=4.6.6).
# A federated extension built against a newer JupyterLab will not load in an
# older one, so keep this tag in sync when bumping those dependencies.
FROM quay.io/jupyter/minimal-notebook:lab-4.6.6

USER root

# System libraries needed to run Chromium headless (npm run test:integration).
# Mirrors what `npx playwright install-deps chromium` installs on Ubuntu 24.04
# (noble), including the t64 package renames.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
        fonts-liberation \
        libasound2t64 \
        libatk-bridge2.0-0t64 \
        libatk1.0-0t64 \
        libatspi2.0-0t64 \
        libcairo2 \
        libcups2t64 \
        libdbus-1-3 \
        libdrm2 \
        libfontconfig1 \
        libfreetype6 \
        libgbm1 \
        libglib2.0-0t64 \
        libharfbuzz0b \
        libnspr4 \
        libnss3 \
        libpango-1.0-0 \
        libx11-6 \
        libxcb1 \
        libxcomposite1 \
        libxdamage1 \
        libxext6 \
        libxfixes3 \
        libxkbcommon0 \
        libxrandr2 \
        xdg-utils \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/*

# Back to the default unprivileged user from the base image.
USER ${NB_UID}
