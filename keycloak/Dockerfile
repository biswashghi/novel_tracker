FROM quay.io/keycloak/keycloak@sha256:be6a86215213145bfb4fb3e2b3ab982a806d00262655abdcf3ffa6a38d241c7c
ENV KC_DB=postgres
COPY --chown=1000:0 apple-identity-provider-*.jar /opt/keycloak/providers/
# Stable provider timestamps prevent optimized startup from detecting a changed JAR.
RUN touch -m --date=@1743465600 /opt/keycloak/providers/*.jar && /opt/keycloak/bin/kc.sh build --db=postgres
