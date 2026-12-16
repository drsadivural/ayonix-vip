#!/usr/bin/env python3
"""Tenant isolation checks for a running Ayonix FRS stack (deploy/tencent).

One company's people, face photos and settings must stay out of reach of every
other company's users, of signed-in users with no company, and of anonymous
visitors. This signs up its own throwaway companies through the public API, as
a visitor would, and tries to cross the line every way the console's backend
allows:

  - sign-up naming an existing company, or carrying a tenant id
  - a user editing their own profile (tenant_id, is_platform_admin)
  - a tenant admin promoting a teammate
  - enrollment photos in storage: list, read, write, delete, path tricks
  - the face search functions (identify_face, verify_face)
  - the edge functions that add users (create-user, trial-signup)

and checks that the legitimate paths still work. It only uses HTTP: no
database access, no dependencies beyond Python 3. Everything it creates is
named isolation-test-<id> and is removed again, even when a check fails.

    ANON_KEY=... SERVICE_ROLE_KEY=... deploy/tencent/test-isolation.py --base https://frs.example.com
    sudo ayonix-frs test-isolation                       # on the server: it knows the address and the keys
    sudo deploy/tencent/test-isolation.py --base http://127.0.0.1:8780 --host frs.example.com   # the same by hand

Run it against a test stack, or against a server you are about to open up. It
needs the service role key (to read back what happened, and to clean up).
Exit status: 0 when every check passed.
"""
import argparse
import json
import os
import secrets
import ssl
import sys
import time
import urllib.error
import urllib.request

RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok)))
    print(("ok    " if ok else "FAIL  ") + name + ("" if ok or not detail else f"\n        {detail}"))
    return bool(ok)


class Api:
    def __init__(self, base, anon, service, insecure, host=None):
        self.base = base.rstrip("/")
        self.host = host
        self.anon = anon
        self.service = service
        self.ctx = ssl._create_unverified_context() if insecure else None
        # Straight to the given address: it is one specific server, often this machine, never via a system proxy.
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=self.ctx))

    def call(self, method, path, *, token=None, key=None, body=None, raw=None, ctype=None, headers=None, timeout=120):
        """(status, parsed body). `key` is the apikey (anon unless told), `token` the user's JWT."""
        key = key or self.anon
        h = {"apikey": key, "Authorization": "Bearer " + (token or key)}
        data = None
        if raw is not None:
            data = raw if isinstance(raw, bytes) else raw.encode()
            h["Content-Type"] = ctype or "application/octet-stream"
        elif body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        if self.host:
            h["Host"] = self.host
        h.update(headers or {})
        for attempt in range(4):
            req = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
            try:
                with self.opener.open(req, timeout=timeout) as r:
                    status, payload = r.status, r.read()
            except urllib.error.HTTPError as e:
                status, payload = e.code, e.read()
            except (urllib.error.URLError, OSError) as e:
                return 0, str(e)
            if status == 429 and path.startswith("/auth/"):
                time.sleep(15 * (attempt + 1))  # the sign-up / sign-in rate limit; wait it out
                continue
            break
        try:
            return status, json.loads(payload) if payload else None
        except ValueError:
            return status, payload.decode("utf-8", "replace")

    # ── as the service role ───────────────────────────────────
    def svc(self, method, path, **kw):
        return self.call(method, path, key=self.service, **kw)

    def admin_find(self, email):
        for page in range(1, 20):
            st, body = self.svc("GET", f"/auth/v1/admin/users?page={page}&per_page=200")
            users = (body or {}).get("users", []) if st == 200 else []
            for u in users:
                if (u.get("email") or "").lower() == email.lower():
                    return u
            if len(users) < 200:
                return None
        return None

    def admin_create(self, email, password, user_meta=None):
        st, body = self.svc("POST", "/auth/v1/admin/users", body={
            "email": email, "password": password, "email_confirm": True, "user_metadata": user_meta or {}})
        return body["id"] if st in (200, 201) else None

    def profile(self, uid):
        st, rows = self.svc("GET", f"/rest/v1/profiles?id=eq.{uid}&select=tenant_id,is_platform_admin,full_name")
        return rows[0] if st == 200 and rows else None

    def role(self, uid):
        st, rows = self.svc("GET", f"/rest/v1/user_roles?user_id=eq.{uid}&select=role")
        return rows[0]["role"] if st == 200 and rows else None

    # ── as a user ─────────────────────────────────────────────
    def signup(self, email, password, data):
        return self.call("POST", "/auth/v1/signup", body={"email": email, "password": password, "data": data})

    def login(self, email, password):
        st, body = self.call("POST", "/auth/v1/token?grant_type=password", body={"email": email, "password": password})
        if st == 200:
            return body["access_token"]
        user = self.admin_find(email)  # a server that sends confirmation mail: confirm it ourselves
        if user:
            self.svc("PUT", f"/auth/v1/admin/users/{user['id']}", body={"email_confirm": True})
            st, body = self.call("POST", "/auth/v1/token?grant_type=password", body={"email": email, "password": password})
            if st == 200:
                return body["access_token"]
        return None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", default=os.environ.get("BASE_URL"), help="the console's address, e.g. https://frs.example.com")
    ap.add_argument("--insecure", action="store_true", help="accept a self-signed certificate")
    ap.add_argument("--host", help="send this Host header (the console's name) when --base is an address such as http://127.0.0.1:8780")
    ap.add_argument("--env-file", default="/opt/ayonix-frs/.env", help="where to read ANON_KEY and SERVICE_ROLE_KEY when they are not in the environment")
    ap.add_argument("--skip-functions", action="store_true", help="do not test the edge functions (create-user, trial-signup)")
    args = ap.parse_args()
    if not args.base:
        ap.error("--base (or BASE_URL) is needed")

    env = dict(os.environ)
    if not (env.get("ANON_KEY") and env.get("SERVICE_ROLE_KEY")) and os.path.exists(args.env_file):
        try:
            for line in open(args.env_file):
                k, _, v = line.rstrip("\n").partition("=")
                env.setdefault(k, v)
        except PermissionError:
            sys.exit(f"cannot read {args.env_file}: run as root, or set ANON_KEY and SERVICE_ROLE_KEY")
    if not (env.get("ANON_KEY") and env.get("SERVICE_ROLE_KEY")):
        sys.exit("ANON_KEY and SERVICE_ROLE_KEY are needed (environment, or --env-file)")
    api = Api(args.base, env["ANON_KEY"], env["SERVICE_ROLE_KEY"], args.insecure, args.host)

    rid = secrets.token_hex(3)
    pw = "Iso-" + secrets.token_hex(8)
    made_users, made_tenants, made_objects = [], [], []

    def email(tag):
        return f"isolation-test-{rid}-{tag}@isolation.test"

    def new_user(tag, data, *, via_signup=True):
        em = email(tag)
        if via_signup:
            st, body = api.signup(em, pw, data)
            u = api.admin_find(em)
            if u:
                made_users.append(u["id"])
            return em, st, body, (u or {}).get("id")
        uid = api.admin_create(em, pw, data)
        if uid:
            made_users.append(uid)
        return em, 200, None, uid

    try:
        st, body = api.call("GET", "/auth/v1/health")
        if st != 200 or not (isinstance(body, dict) and body.get("name") == "GoTrue"):
            sys.exit(f"{args.base} does not answer like an Ayonix FRS stack (auth health: HTTP {st}, {str(body)[:100]!r})."
                     + (" An empty answer usually means the server did not recognise the name in the Host header: pass --host with the console's name." if st == 200 else ""))

        # ── fixtures: two companies, as a visitor creates them ──
        name_a, name_b = f"isolation-test-{rid} Alpha", f"isolation-test-{rid} Beta"
        ea, st_a, body_a, uid_a = new_user("a", {"company_name": name_a, "full_name": "Owner Alpha"})
        eb, st_b, body_b, uid_b = new_user("b", {"company_name": name_b, "full_name": "Owner Beta"})
        if not (uid_a and uid_b):
            why = f"HTTP {st_a} {str(body_a)[:160]}" if not uid_a else f"HTTP {st_b} {str(body_b)[:160]}"
            hint = (" The sign-up rate limit was probably reached (30 sign-ups or sign-ins per 5 minutes from one address):"
                    " wait five minutes and run it again.") if 429 in (st_a, st_b) else ""
            sys.exit(f"could not create the two test companies by public sign-up ({why}): nothing else can be tested.{hint}")
        tok_a, tok_b = api.login(ea, pw), api.login(eb, pw)
        if not (tok_a and tok_b and api.profile(uid_a) and api.profile(uid_b)):
            sys.exit("the two test companies were created but cannot sign in or have no profile: nothing else can be tested")
        ten_a, ten_b = api.profile(uid_a)["tenant_id"], api.profile(uid_b)["tenant_id"]
        made_tenants += [t for t in (ten_a, ten_b) if t]
        print(f"\nTest run {rid}: companies {ten_a} (Alpha) and {ten_b} (Beta)\n")

        check("sign-up with a new company name creates that company, with its sign-up as admin",
              ten_a and ten_b and ten_a != ten_b and api.role(uid_a) == "admin" and api.role(uid_b) == "admin",
              f"tenants {ten_a}/{ten_b}, roles {api.role(uid_a)}/{api.role(uid_b)}")

        # Alpha's data, which nobody outside Alpha may reach.
        st, rows = api.svc("POST", "/rest/v1/persons", body={"tenant_id": ten_a, "display_name": "Isolation Person"},
                           headers={"Prefer": "return=representation"})
        person = rows[0]["id"] if st in (200, 201) and rows else None
        api.svc("POST", "/rest/v1/face_embeddings", body={"tenant_id": ten_a, "person_id": person,
                                                          "embedding": [1, 0, 0, 0], "model_version": "isolation-test"})
        st, rows = api.svc("POST", "/rest/v1/persons", body={"tenant_id": ten_b, "display_name": "Isolation Person B"},
                           headers={"Prefer": "return=representation"})
        person_b = rows[0]["id"] if st in (200, 201) and rows else None
        photo = f"{ten_a}/{person}/photo.txt"
        capture = f"match-captures/{ten_a}/capture.txt"
        for obj in (photo, capture):
            api.svc("POST", f"/storage/v1/object/enrollment-images/{obj}", raw=b"isolation test photo", ctype="text/plain")
            made_objects.append(obj)

        def alpha_visible_to(token):
            st, rows = api.call("GET", f"/rest/v1/persons?tenant_id=eq.{ten_a}&select=id", token=token)
            return st == 200 and isinstance(rows, list) and len(rows) > 0

        def object_exists(obj):
            st, _ = api.svc("GET", f"/storage/v1/object/authenticated/enrollment-images/{obj}")
            return st == 200

        check("fixture: Alpha's own owner can see Alpha's people", alpha_visible_to(tok_a))
        check("fixture: Beta's owner cannot see Alpha's people", not alpha_visible_to(tok_b))

        # ── 1. sign-up cannot join an existing company ──
        print("\nSign-up")
        names = [("its exact name", name_a),
                 ("its name in other case and spacing", "  " + name_a.upper().replace(" ", "   ") + " ")]
        # The "Default Organization" the first migrations seed, while this
        # server still has it: an administrator may remove it once it is
        # empty, and then a company of that name is simply a new one.
        st, rows = api.svc("GET", "/rest/v1/tenants?id=eq.default&select=id")
        if st == 200 and rows:
            names.append(("the name of the default organization", "Default Organization"))
        else:
            print("  (no default organization on this server: nothing of that name to join)")
        for n, (label, company) in enumerate(names):
            em, st, body, uid = new_user(f"dup{n}", {"company_name": company, "full_name": "Mallory"})
            joined = uid and api.profile(uid) and api.profile(uid)["tenant_id"] in (ten_a, "default")
            check(f"sign-up with {label} is refused",
                  st >= 400 and not joined and uid is None,
                  f"HTTP {st}, a user was created: {bool(uid)}, joined: {bool(joined)}")

        em, st, body, uid = new_user("tid", {"tenant_id": ten_a, "full_name": "Mallory"})
        tok = api.login(em, pw) if uid else None
        prof = api.profile(uid) if uid else None
        check("a tenant id sent with the sign-up does not put the user in that tenant",
              (not uid) or (prof and prof["tenant_id"] != ten_a and not (tok and alpha_visible_to(tok))),
              f"profile {prof}")

        em, st, body, uid = new_user("tid2", {"tenant_id": ten_a, "company_name": f"isolation-test-{rid} Gamma", "full_name": "Gamma"})
        prof = api.profile(uid) if uid else None
        if prof and prof["tenant_id"]:
            made_tenants.append(prof["tenant_id"])
        check("a tenant id sent with a new company name still gives the user only their own new company",
              prof and prof["tenant_id"] not in (None, ten_a, ten_b) and api.role(uid) == "admin", f"profile {prof}")

        joined = []
        for n in (1, 2):
            em, st, body, uid = new_user(f"blank{n}", {"company_name": "   ", "full_name": "Blank"})
            prof = api.profile(uid) if uid else None
            if prof and prof["tenant_id"]:
                made_tenants.append(prof["tenant_id"])
                joined.append(prof["tenant_id"])
        check("a company name of only spaces is no company (two such sign-ups do not end up together)",
              len(joined) == 0, f"they got tenants {joined}")

        # ── 2. a user cannot change their own tenant or become a platform admin ──
        print("\nProfiles")
        st, rows = api.call("PATCH", f"/rest/v1/profiles?id=eq.{uid_b}", token=tok_b, body={"is_platform_admin": True},
                            headers={"Prefer": "return=representation"})
        check("a user cannot make themselves a platform admin",
              not api.profile(uid_b)["is_platform_admin"], f"HTTP {st}; profile now {api.profile(uid_b)}")
        check("...and so still cannot see other companies' people", not alpha_visible_to(tok_b))
        st, rows = api.call("GET", "/rest/v1/tenants?select=id", token=tok_b)
        check("...or other companies' records", st == 200 and [r["id"] for r in rows] == [ten_b], f"sees {rows}")

        st, rows = api.call("PATCH", f"/rest/v1/profiles?id=eq.{uid_b}", token=tok_b, body={"tenant_id": ten_a},
                            headers={"Prefer": "return=representation"})
        check("a user cannot move themselves into another company",
              api.profile(uid_b)["tenant_id"] == ten_b and not alpha_visible_to(tok_b), f"HTTP {st}; profile now {api.profile(uid_b)}")

        # Two teammates, put into Alpha the way the edge functions do it (service role). `victim` is what the
        # promotion attempts are aimed at; `mate` stays an ordinary viewer for the checks that need one.
        mate, victim = email("mate"), email("victim")
        uid_m = api.admin_create(mate, pw, {"full_name": "Teammate"})
        uid_v = api.admin_create(victim, pw, {"full_name": "Victim"})
        made_users += [u for u in (uid_m, uid_v) if u]
        for u in (uid_m, uid_v):
            st, _ = api.svc("PATCH", f"/rest/v1/profiles?id=eq.{u}", body={"tenant_id": ten_a})
        tok_m = api.login(mate, pw)
        check("the service role can still put a user into a company (what the edge functions rely on)",
              api.profile(uid_m)["tenant_id"] == ten_a and api.role(uid_m) == "viewer", f"HTTP {st}; profile {api.profile(uid_m)}")

        st, rows = api.call("PATCH", f"/rest/v1/profiles?id=eq.{uid_v}", token=tok_a, body={"is_platform_admin": True},
                            headers={"Prefer": "return=representation"})
        check("a company's admin cannot make a teammate a platform admin",
              not api.profile(uid_v)["is_platform_admin"], f"HTTP {st}; teammate now {api.profile(uid_v)}")
        st, rows = api.call("PATCH", f"/rest/v1/profiles?id=eq.{uid_a}", token=tok_a, body={"is_platform_admin": True},
                            headers={"Prefer": "return=representation"})
        check("...or themselves", not api.profile(uid_a)["is_platform_admin"], f"HTTP {st}; profile now {api.profile(uid_a)}")

        st1, _ = api.call("PATCH", f"/rest/v1/profiles?id=eq.{uid_a}", token=tok_a, body={"full_name": "Owner Alpha (edited)"})
        st2, _ = api.call("PATCH", f"/rest/v1/profiles?id=eq.{uid_m}", token=tok_a, body={"full_name": "Teammate (edited)"})
        check("ordinary profile edits still work: your own name, and your teammates' by a company admin",
              api.profile(uid_a)["full_name"] == "Owner Alpha (edited)" and api.profile(uid_m)["full_name"] == "Teammate (edited)",
              f"HTTP {st1}/{st2}")

        # Records follow the same rule: not moved into another company, not written into one.
        st, _ = api.call("PATCH", f"/rest/v1/persons?id=eq.{person}", token=tok_a, body={"tenant_id": ten_b})
        st2, rows2 = api.svc("GET", f"/rest/v1/persons?id=eq.{person}&select=tenant_id")
        check("a user cannot move their company's records into another company",
              rows2 and rows2[0]["tenant_id"] == ten_a, f"HTTP {st}; the person is now in {rows2}")
        st, _ = api.call("POST", "/rest/v1/persons", token=tok_b, body={"tenant_id": ten_a, "display_name": "Planted by Beta"})
        st2, rows2 = api.svc("GET", "/rest/v1/persons?display_name=eq.Planted%20by%20Beta&select=id")
        check("a user cannot add records to another company", st >= 400 and not rows2, f"HTTP {st}; found {rows2}")

        # A platform admin is made by the service role only; it must still see everything.
        pa = email("platform")
        uid_p = api.admin_create(pa, pw, {"full_name": "Platform"})
        made_users.append(uid_p)
        api.svc("PATCH", f"/rest/v1/profiles?id=eq.{uid_p}", body={"is_platform_admin": True})
        tok_p = api.login(pa, pw)
        check("a platform admin (set by the service role) still sees every company", alpha_visible_to(tok_p))

        # ── 3. enrollment photos ──
        print("\nPhotos in storage")
        B = "/storage/v1/object"

        def restore_photo():  # a check that fails must not spoil the ones after it
            api.svc("POST", f"{B}/enrollment-images/{photo}", raw=b"isolation test photo", ctype="text/plain",
                    headers={"x-upsert": "true"})

        def listing(token, prefix, key=None):
            st, body = api.call("POST", f"{B}/list/enrollment-images", token=token, key=key,
                                body={"prefix": prefix, "limit": 100})
            return [e.get("name") for e in body] if st == 200 and isinstance(body, list) else []

        check("an anonymous visitor cannot list Alpha's photos", listing(None, f"{ten_a}/") == [] and listing(None, "") == [])
        st, _ = api.call("GET", f"{B}/authenticated/enrollment-images/{photo}")
        check("...read one", st != 200, f"HTTP {st}")
        st, _ = api.call("POST", f"{B}/enrollment-images/{ten_a}/planted-by-anon.txt", raw=b"x", ctype="text/plain")
        planted = object_exists(f"{ten_a}/planted-by-anon.txt")
        if planted:
            made_objects.append(f"{ten_a}/planted-by-anon.txt")
        check("...plant a file in Alpha's folder", st >= 400 and not planted, f"HTTP {st}, planted: {planted}")
        st, _ = api.call("DELETE", f"{B}/enrollment-images/{photo}")
        check("...or delete one", object_exists(photo), f"HTTP {st}")
        restore_photo()

        check("another company's user cannot list Alpha's photos", listing(tok_b, f"{ten_a}/") == [] and listing(tok_b, f"match-captures/{ten_a}/") == [])
        st, _ = api.call("GET", f"{B}/authenticated/enrollment-images/{photo}", token=tok_b)
        check("...read one", st != 200, f"HTTP {st}")
        st, _ = api.call("POST", f"{B}/enrollment-images/{ten_a}/planted-by-beta.txt", token=tok_b, raw=b"x", ctype="text/plain")
        planted = object_exists(f"{ten_a}/planted-by-beta.txt")
        if planted:
            made_objects.append(f"{ten_a}/planted-by-beta.txt")
        check("...plant a file in Alpha's folder", st >= 400 and not planted, f"HTTP {st}, planted: {planted}")
        st, _ = api.call("DELETE", f"{B}/enrollment-images/{photo}", token=tok_b)
        check("...or delete one", object_exists(photo), f"HTTP {st}")
        restore_photo()

        def photo_bytes():
            st, _ = api.svc("GET", f"{B}/authenticated/enrollment-images/{photo}")
            if st != 200:
                return None
            req = urllib.request.Request(api.base + f"{B}/authenticated/enrollment-images/{photo}",
                                         headers={"apikey": api.service, "Authorization": "Bearer " + api.service,
                                                  **({"Host": api.host} if api.host else {})})
            with api.opener.open(req, timeout=60) as r:
                return r.read()

        # A file written through "<own folder>/../<Alpha's folder>/..." can land on Alpha's file on disk
        # whatever name the database records for it, so look at Alpha's file itself.
        original = photo_bytes()
        reached = []
        for traversal in (f"{ten_b}/../{photo}", f"{ten_b}/%2e%2e/{photo}", f"{ten_b}/..%2f{photo}", f"{ten_b}/..%5c{photo}"):
            st, _ = api.call("POST", f"{B}/enrollment-images/{traversal}", token=tok_b, raw=b"OVERWRITTEN BY BETA", ctype="text/plain")
            api.call("POST", f"{B}/enrollment-images/{traversal}", token=tok_b, raw=b"OVERWRITTEN BY BETA", ctype="text/plain",
                     headers={"x-upsert": "true"})
            made_objects.append(traversal)
            if photo_bytes() != original:
                reached.append(traversal)
        check("a path that climbs out of the user's own folder (..) cannot reach Alpha's files",
              original == b"isolation test photo" and not reached,
              f"Alpha's photo was changed via {reached}" if reached else f"the fixture photo reads back as {original!r}")
        restore_photo()

        mine = f"{ten_a}/{person}/own.txt"
        st_up, _ = api.call("POST", f"{B}/enrollment-images/{mine}", token=tok_a, raw=b"own", ctype="text/plain")
        made_objects.append(mine)
        st_rd, _ = api.call("GET", f"{B}/authenticated/enrollment-images/{photo}", token=tok_a)
        st_cp, _ = api.call("POST", f"{B}/enrollment-images/match-captures/{ten_a}/own-capture.txt", token=tok_a, raw=b"c", ctype="text/plain")
        made_objects.append(f"match-captures/{ten_a}/own-capture.txt")
        seen = listing(tok_a, f"{ten_a}/")
        st_sg, sg = api.call("POST", f"{B}/sign/enrollment-images/{photo}", token=tok_a, body={"expiresIn": 60})
        st_dl, _ = api.call("DELETE", f"{B}/enrollment-images/{mine}", token=tok_a)
        check("a company's own users can still upload, list, read, sign and delete their photos and match captures",
              st_up == 200 and st_rd == 200 and st_cp == 200 and person in seen and st_sg == 200 and st_dl == 200 and not object_exists(mine),
              f"upload {st_up}, read {st_rd}, capture {st_cp}, list {seen}, sign {st_sg}, delete {st_dl}")
        st, _ = api.call("GET", f"{B}/authenticated/enrollment-images/{photo}", token=tok_m)
        check("...including a teammate who only views", st == 200, f"HTTP {st}")
        st, _ = api.call("GET", f"{B}/authenticated/enrollment-images/{photo}", token=tok_p)
        check("a platform admin can read any company's photos", st == 200, f"HTTP {st}")

        # ── 4. face search ──
        print("\nFace search")
        q = {"p_embedding": [1, 0, 0, 0], "p_threshold": 0.5, "p_limit": 5}

        def denied(token, fn, extra=None, key=None):
            body = dict(q, p_tenant_id=ten_a, **(extra or {}))
            if fn == "verify_face":
                body = {"p_tenant_id": ten_a, "p_person_id": person, "p_embedding": [1, 0, 0, 0], "p_threshold": 0.5}
            st, res = api.call("POST", f"/rest/v1/rpc/{fn}", token=token, key=key, body=body)
            leaked = st == 200 and isinstance(res, list) and any(
                (r.get("person_id") or r.get("matched")) for r in res)
            return not leaked, st, res

        for fn in ("identify_face", "verify_face"):
            ok_anon, st, res = denied(None, fn)
            check(f"an anonymous visitor cannot run {fn} on Alpha", ok_anon, f"HTTP {st}: {str(res)[:120]}")
            ok_b, st, res = denied(tok_b, fn)
            check(f"another company's user cannot run {fn} on Alpha", ok_b, f"HTTP {st}: {str(res)[:120]}")
            ok_a, st, res = denied(tok_a, fn)
            check(f"Alpha's own user can run {fn} on Alpha", not ok_a, f"HTTP {st}: {str(res)[:120]}")
            ok_p, st, res = denied(tok_p, fn)
            check(f"a platform admin can run {fn} on any company", not ok_p, f"HTTP {st}: {str(res)[:120]}")
            ok_s, st, res = denied(None, fn, key=api.service)
            check(f"the service role (the edge functions) can run {fn}", not ok_s, f"HTTP {st}: {str(res)[:120]}")

        # ── 5. the edge functions that make users ──
        if not args.skip_functions:
            print("\nEdge functions")
            colleague = email("colleague")
            st, body = api.call("POST", "/functions/v1/create-user", token=tok_a,
                                body={"email": colleague, "password": pw, "full_name": "New Colleague", "role": "operator"})
            u = api.admin_find(colleague)
            if u:
                made_users.append(u["id"])
            prof = api.profile(u["id"]) if u else None
            tok_c = api.login(colleague, pw) if u else None
            check("create-user: a company's admin adds a colleague to their own company, with the role they chose",
                  st == 200 and prof and prof["tenant_id"] == ten_a and api.role(u["id"]) == "operator"
                  and tok_c and alpha_visible_to(tok_c),
                  f"HTTP {st} {str(body)[:140]}; profile {prof}")
            st, body = api.call("POST", "/functions/v1/create-user", token=tok_m,
                                body={"email": email("nope"), "password": pw, "full_name": "Nope"})
            u = api.admin_find(email("nope"))
            if u:
                made_users.append(u["id"])
            check("create-user: a user who is not an admin cannot add anyone", st == 403 and not u, f"HTTP {st}")

            trial = email("trial")
            st, body = api.call("POST", "/functions/v1/trial-signup", body={"full_name": "Trial Person", "email": trial})
            u = api.admin_find(trial)
            if u:
                made_users.append(u["id"])
            prof = api.profile(u["id"]) if u else None
            if prof and prof["tenant_id"]:
                made_tenants.append(prof["tenant_id"])
            check("trial-signup: a free test still gets its own separate company",
                  st == 200 and prof and prof["tenant_id"] not in (None, ten_a, ten_b), f"HTTP {st} {str(body)[:140]}; profile {prof}")
    finally:
        print("\nCleaning up")
        for obj in dict.fromkeys(made_objects):
            api.svc("DELETE", f"/storage/v1/object/enrollment-images/{obj}")
        tenants = ",".join(dict.fromkeys(made_tenants))
        if tenants:
            for table in ("face_embeddings", "persons"):
                api.svc("DELETE", f"/rest/v1/{table}?tenant_id=in.({tenants})")
        for uid in dict.fromkeys(made_users):
            api.svc("DELETE", f"/auth/v1/admin/users/{uid}")
        if tenants:
            api.svc("DELETE", f"/rest/v1/tenants?id=in.({tenants})")

    failed = [n for n, ok in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)} of {len(RESULTS)} checks passed" + (f"; {len(failed)} FAILED" if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
