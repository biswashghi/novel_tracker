# Keycloak 26.8.3 (multi-platform image)
FROM quay.io/keycloak/keycloak@sha256:d4b6ba7b426d96b94d4b47d631d6eaa435c86a4857785491522aec92c51bc222
ENV KC_DB=postgres
COPY --chown=1000:0 apple-identity-provider-*.jar /opt/keycloak/providers/
# Stable provider timestamps prevent optimized startup from detecting a changed JAR.
RUN touch -m --date=@1743465600 /opt/keycloak/providers/*.jar && /opt/keycloak/bin/kc.sh build --db=postgres
