-- NetBird can also be reached with the resource-owner password credentials
-- grant against the deployment's identity provider, which is what operators
-- expect when the dashboard login is a plain user and password.

alter table vpn_services
    drop constraint if exists vpn_services_auth_mode_check;
alter table vpn_services
    add constraint vpn_services_auth_mode_check
    check (auth_mode in ('pat', 'oauth', 'password'));
