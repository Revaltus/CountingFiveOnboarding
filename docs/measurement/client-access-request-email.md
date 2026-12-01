# Client email: read-only access to Search Console + Google Analytics

Send before the new site's DNS cutover. The baseline only works while the old site's history is still in Google (Search Console keeps 16 months).
Replace the [bracketed] parts. The service-account email below is the live one (2026-12-01).

---

**Subject:** Quick favor before launch: read-only access to your Google data

Hi [First name],

Before we launch your new website, we want to take a snapshot of how your current site performs in Google: which searches find you, which pages people land on, and how many of those visits turn into inquiries. That gives us an honest "before" picture. After launch, we can show you exactly what improved, instead of guessing.

To do that, we need **read-only** access to two Google tools you may already have. It takes about 5 minutes. You'll be adding an automated Revaltus reporting account, not a person:

```
revaltus-site-data@project-efc4f2fa-c79d-473d-924.iam.gserviceaccount.com
```

**1. Google Search Console** (search.google.com/search-console)
1. Open your website's property.
2. Click **Settings → Users and permissions → Add user**.
3. Paste the address above and choose **Restricted** (view-only).
4. Click **Add**.

**2. Google Analytics** (analytics.google.com)
1. Click **Admin** (the gear icon, bottom left).
2. Click **Property access management**, then the **+** button and **Add users**.
3. Paste the address above and choose the **Viewer** role.
4. Untick "Notify new users by email". It's an automated account, so it can't receive mail.
5. Click **Add**.

**What this access can and can't do:** it can only *read* reports. It can't change your settings, your website or your ads, and it can't add other users. You can remove it at any time from the same screens.

**Not sure you have these accounts?** That's common. Your previous web company may have set them up, or they may not exist yet. Just reply and let us know, or send us the name of whoever manages your current website, and we'll handle it from there. If you don't have them, we'll set them up as part of your launch.

Thanks!
[Your name]
Revaltus
