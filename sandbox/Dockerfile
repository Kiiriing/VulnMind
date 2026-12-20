FROM kalilinux/kali-rolling

# 镜像源/下载代理可在受限网络用 --build-arg 覆盖，默认保持官方地址
ARG KALI_MIRROR=http.kali.org
ARG PYPI_INDEX=https://pypi.org/simple
ARG GH_PROXY=
ARG OSV_VERSION=2.7.1
ARG AMASS_VERSION=4.2.0
ARG ZAP_SCRIPTS_REF=main

ENV DEBIAN_FRONTEND=noninteractive \
    HOME=/tmp

RUN if [ "$KALI_MIRROR" != "http.kali.org" ]; then \
        sed -i "s|http.kali.org|$KALI_MIRROR|g" /etc/apt/sources.list.d/kali.sources; \
    fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl dnsutils whois \
        nmap sqlmap nikto gobuster ffuf hydra dirb \
        whatweb wafw00f testssl.sh ssh-audit enum4linux snmp seclists \
        python3 python3-pip git ruby \
    && rm -rf /var/lib/apt/lists/*

# Heavier / optional packages: a mirror snapshot may not ship every one.
RUN for pkg in nuclei commix exploitdb gitleaks trivy bandit dalfox metasploit-framework \
        amass naabu katana arjun wapiti trufflehog zaproxy default-jre-headless \
        python3-yaml python3-six; do \
        apt-get update >/dev/null; \
        apt-get install -y --no-install-recommends "$pkg" || echo "optional package skipped: $pkg"; \
        rm -rf /var/lib/apt/lists/*; \
    done

# semgrep 仅 PyPI 提供；zaproxy 提供 ZAP 脚本依赖的 zapv2 模块
# Kali 的 Python 为 externally-managed，需 --break-system-packages，且忽略无 RECORD 的 Debian 包
RUN pip install --no-cache-dir --break-system-packages --ignore-installed \
        -i "$PYPI_INDEX" semgrep zaproxy

# 补齐 subfinder 与 Kali 上的 ProjectDiscovery httpx（包名 httpx-toolkit），
# 单独一层安装以复用已有镜像缓存，并强制覆盖同名的 Python httpx CLI。
RUN apt-get update \
    && apt-get install -y --no-install-recommends subfinder httpx-toolkit tar \
    && rm -rf /var/lib/apt/lists/* \
    && ln -sf /usr/bin/httpx-toolkit /usr/local/bin/httpx \
    && test -x /usr/local/bin/httpx \
    && test -x /usr/bin/subfinder

# nuclei 默认在 $HOME 查找模板，而运行时 HOME=/tmp 且 /tmp 被挂载为 tmpfs；显式安装到固定目录。
RUN mkdir -p /opt/vulnhunter/nuclei-templates \
    && if [ -d /usr/share/nuclei-templates ]; then cp -a /usr/share/nuclei-templates/. /opt/vulnhunter/nuclei-templates/; fi \
    && if [ -z "$(ls -A /opt/vulnhunter/nuclei-templates)" ]; then \
        curl -fsSL "${GH_PROXY}https://github.com/projectdiscovery/nuclei-templates/archive/refs/heads/main.tar.gz" \
        | tar -xz --strip-components=1 -C /opt/vulnhunter/nuclei-templates; \
    fi \
    && test -n "$(ls -A /opt/vulnhunter/nuclei-templates)"

# 新版 Kali 的 testssl.sh 包可执行名为 testssl，补一个别名
RUN if [ -x /usr/bin/testssl ]; then ln -sf /usr/bin/testssl /usr/local/bin/testssl.sh; fi

# Kali 的 amass 已升级到 5.x（去掉了 -passive），用 4.2.0 官方二进制覆盖（/usr/local/bin 优先）
RUN curl -fsSL -o /tmp/amass.zip \
        "${GH_PROXY}https://github.com/owasp-amass/amass/releases/download/v${AMASS_VERSION}/amass_linux_amd64.zip" \
    && python3 -c "import zipfile; zipfile.ZipFile('/tmp/amass.zip').extract('amass_Linux_amd64/amass', '/tmp/amass_x')" \
    && cp /tmp/amass_x/amass_Linux_amd64/amass /usr/local/bin/amass \
    && chmod +x /usr/local/bin/amass \
    && rm -rf /tmp/amass_x /tmp/amass.zip

# Kali 源没有 osv-scanner，取官方 release 二进制
RUN curl -fsSL -o /usr/local/bin/osv-scanner \
        "${GH_PROXY}https://github.com/google/osv-scanner/releases/download/v${OSV_VERSION}/osv-scanner_linux_amd64" \
    && chmod +x /usr/local/bin/osv-scanner

# Kali 的 zaproxy 包只带 zap.sh，不含 CLI 脚本，需要单独取并补上 ZAP 启动路径
RUN for s in zap-baseline.py zap-full-scan.py zap_common.py; do \
        curl -fsSL -o "/usr/share/zaproxy/$s" \
            "${GH_PROXY}https://raw.githubusercontent.com/zaproxy/zaproxy/${ZAP_SCRIPTS_REF}/docker/$s" || exit 1; \
    done \
    && sed -i '1s|.*|#!/usr/bin/env python3|' /usr/share/zaproxy/zap-baseline.py /usr/share/zaproxy/zap-full-scan.py \
    && chmod +x /usr/share/zaproxy/zap-baseline.py /usr/share/zaproxy/zap-full-scan.py \
    && ln -sf /usr/share/zaproxy/zap-baseline.py /usr/local/bin/zap-baseline.py \
    && ln -sf /usr/share/zaproxy/zap-full-scan.py /usr/local/bin/zap-full-scan.py \
    && mkdir -p /zap \
    && printf '#!/bin/sh\nexec /usr/share/zaproxy/zap.sh "$@"\n' > /zap/zap-x.sh \
    && chmod +x /zap/zap-x.sh

RUN mkdir -p /opt/vulnhunter/wordlists
COPY wordlists/ /opt/vulnhunter/wordlists/

WORKDIR /work
ENTRYPOINT []
