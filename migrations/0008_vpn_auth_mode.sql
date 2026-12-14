-- NetBird can be reached either with a Personal Access Token (PAT) or with an
-- OAuth2 client-credentials pair from the deployment's identity provider
-- (Keycloak, Auth0, ...). The mode is metadata only: client_id, client secret
-- and the token URL stay sealed in the credentials vault.

alter table vpn_services
    add column if not exists auth_mode text not null default 'pat';

alter table vpn_services
    drop constraint if exists vpn_services_auth_mode_check;
alter table vpn_services
    add constraint vpn_services_auth_mode_check
    check (auth_mode in ('pat', 'oauth'));
