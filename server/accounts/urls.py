"""Give the URLs of the account, passkey and device views."""

from django.urls import path

from . import devices, passkeys, views

urlpatterns = [
    path("setup", views.setup),
    path("salt", views.salt),
    path("signup", views.signup),
    path("signin", views.signin),
    path("signout", views.signout),
    path("reauth", views.reauth),
    path("me", views.me),
    path("reset-signin", views.reset_signin),
    path("password", views.password),
    path("recovery", views.recovery),
    path("account/keys", views.replace_keys),
    path("password/remove", passkeys.remove_password),
    path("passkeys", passkeys.passkeys),
    path("passkeys/register/options", passkeys.register_options),
    path("passkeys/register", passkeys.register),
    path("passkeys/<int:passkey_id>/remove", passkeys.remove),
    path("passkeys/signin/options", passkeys.signin_options),
    path("passkeys/signin", passkeys.signin),
    path("passkeys/reauth/options", passkeys.reauth_options),
    path("passkeys/reauth", passkeys.reauth),
    path("devices", devices.devices),
    path("devices/<uuid:device_id>/revoke", devices.revoke),
    path("pairing", devices.pairing_start),
    path("pairing/waiting", devices.pairing_waiting),
    path("pairing/<uuid:pairing_id>", devices.pairing),
]
