# Nursery Command Center — دليل تشغيل السيرفر (Runbook)

موجَّه لمهندس الـ DevOps الفريلانسر المسؤول عن السيرفرات. النسخة الإنجليزية: [RUNBOOK.md](RUNBOOK.md).
المالك: خالد. للتواصل مع المطوّر: الشخص الذي يدير مستودع GitHub.

**قواعد لا استثناء فيها** (CLAUDE.md):

- البيانات الشخصية (الأطفال والأسر والموظفون) تبقى على سيرفرات داخل مصر. لا تُضِف أي خدمة تخزّنها أو تستقبلها خارج مصر: لا log shippers، ولا error trackers، ولا analytics.
- بيئة الـ staging لا تحتوي إلا على بيانات وهمية. ممنوع نسخ بيانات الـ production أو أي backup منها إلى الـ staging.
- ممنوع تعديل أو حذف صفوف يدويًا في قاعدة البيانات. السجلات المالية append-only (إضافة فقط)، والتصحيحات تتم من داخل التطبيق. لو رأيت أن بيانات ما يجب أن تتغير، توقّف واتصل بالمطوّر.
- يجب أن يتصل التطبيق بقاعدة البيانات بالمستخدم `yanmu_app`، وليس أبدًا بمالك قاعدة البيانات. السيرفر يرفض أن يبدأ في غير ذلك؛ لا تلتفّ على هذا.

---

## 1. ما الذي يعمل وأين

| المكوّن | الـ Production (الموصى به) | الخيار الاقتصادي |
| --- | --- | --- |
| سيرفر التطبيق | Huawei Cloud ECS، القاهرة، حوالي 4 vCPU / 8 GB، Ubuntu 24.04 | VPS مصري واحد، RAM لا تقل عن 4 GB، Ubuntu 24.04 |
| قاعدة البيانات | Huawei RDS for PostgreSQL 16 (backups تلقائية + point-in-time recovery) | PostgreSQL 16 في container على نفس الـ VPS (`--local-db`) |
| مكان ثانٍ للـ backup | OBS bucket على Huawei، القاهرة (خدمة مختلفة عن RDS) | سيرفر مصري ثانٍ عبر SFTP، أو OBS |
| HTTPS | container لـ Caddy؛ شهادة مجانية تتجدد تلقائيًا | نفس الشيء |

بيئتان، **لكل منهما سيرفر مستقل**:

- **Staging**: `APP_ENV=staging`، `DEMO_MODE=true`، بيانات وهمية فقط. المالك والموظفون يجرّبون الإصدارات الجديدة هنا أولًا.
- **Production**: `APP_ENV=production`، بيانات حقيقية.

كل شيء موجود في `/opt/yanmu` ويعمل تحت مستخدم Linux اسمه `yanmu`:

```
/opt/yanmu/.env                 settings and passwords (chmod 600; never commit)
/opt/yanmu/.backup-passphrase   encrypts backups (chmod 400; a printed copy is in the owner's safe)
/opt/yanmu/.deploy/             which version runs now, the previous one, history.log
/var/backups/yanmu/             the last 7 nightly backups (encrypted) and last-success
```

(بالعربي: `.env` فيه الإعدادات وكلمات المرور (chmod 600؛ لا يُعمل له commit أبدًا). `.backup-passphrase` يشفّر الـ backups (chmod 400؛ ونسخة مطبوعة منه في خزنة المالك). `.deploy/` فيه الإصدار الذي يعمل الآن والإصدار السابق و history.log. و`/var/backups/yanmu/` فيه آخر 7 backups ليلية (مشفّرة) وملف last-success.)

الـ Containers (`docker compose -f docker-compose.prod.yml …`):

- `app`: تطبيق الويب. ويشغّل أيضًا job التنبيهات كل دقيقة.
- `caddy`: الـ HTTPS أمام التطبيق.
- `tools`: أوامر تُشغَّل مرة واحدة، مثل الـ migrations والـ jobs اليومية.
- `db`: في الخيار الاقتصادي فقط.

الـ Timers (`systemctl list-timers 'yanmu-*'`):

| الـ Timer | التوقيت (بتوقيت القاهرة) | ماذا يشغّل |
| --- | --- | --- |
| `yanmu-jobs.timer` | 00:30 و 09:05 | `deploy/run-tool.sh pnpm -s jobs`: غرامات التأخير، وفواتير الشهر، والأرقام اليومية |
| `yanmu-backup.timer` | 02:00 | `deploy/backup.sh` (على الـ production فقط) |

---

## 2. الإعداد الأول (مرة واحدة لكل سيرفر)

**قبل أن تبدأ، يوفّر المالك ما يلي:**

- السيرفر (ECS أو VPS)، مع صلاحية دخول SSH لك.
- في الإعداد الموصى به: RDS instance بـ PostgreSQL 16 و OBS bucket. الاثنان في **منطقة القاهرة (Cairo region)**، وفي نفس الـ VPC الخاص بالـ ECS.
- اسم نطاق (domain)، مثلًا `app.<nursery>.com` للـ production و`staging.<nursery>.com` للـ staging. أنشئ **A record** في الـ DNS يشير إلى الـ public IP لكل سيرفر.

المالك هو من ينشئ هذه الحسابات ويدفع ثمنها؛ أنت لا تُدخل أي بيانات دفع إطلاقًا.

**على السيرفر:**

1. ادخل على السيرفر وشغّل سكربت الإعداد. يستغرق من 5 إلى 10 دقائق.

   ```bash
   curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/deploy/setup-server.sh -o setup-server.sh
   sudo bash setup-server.sh --env production --domain app.example.eg --repo https://github.com/<owner>/<repo>.git
   # budget option: add --local-db
   # staging server: --env staging --domain staging.example.eg
   ```

   (في الخيار الاقتصادي أضف `--local-db`. ولسيرفر الـ staging استخدم `--env staging --domain staging.example.eg`.)

   السكربت يثبّت:
   - Docker
   - firewall لا يسمح إلا بـ SSH و 80 و 443
   - fail2ban
   - تحديثات أمنية تلقائية
   - rclone و gpg

   ويقوم أيضًا بعمل clone للتطبيق في `/opt/yanmu`، ويكتب ملف `.env` بكلمات مرور عشوائية جديدة، وينشئ الـ backup passphrase، ويثبّت الـ timers.

2. **في حالة RDS فقط.** أنشئ قاعدة البيانات `yanmu` من الـ RDS console. ثم افتح `.env` واستبدل `<rds-address>` و`<rds-admin-password>`:

   ```bash
   sudo -u yanmu nano /opt/yanmu/.env
   ```

   اترك `sslmode=require` كما هو. وفي الـ security group الخاص بالـ RDS، اسمح بالـ port 5432 **فقط** من العنوان الداخلي (private address) للـ ECS.

3. املأ `BACKUP_REMOTE` في `.env` واضبط الـ remote باستخدام rclone:

   ```bash
   sudo -u yanmu rclone config
   #   n (new remote) → name: obs → type: s3 → provider: HuaweiOBS
   #   → access key / secret key (an IAM user that can write only this bucket)
   #   → region af-north-1 / endpoint obs.af-north-1.myhuaweicloud.com   (Cairo; check the OBS console)
   # then in .env:  BACKUP_REMOTE=obs:<bucket-name>
   sudo -u yanmu rclone lsf obs:<bucket-name>      # must answer without an error
   ```

   (الـ access key والـ secret key لمستخدم IAM لا يملك صلاحية الكتابة إلا على هذا الـ bucket فقط. المنطقة `af-north-1` هي القاهرة؛ تأكد منها من الـ OBS console. والأمر الأخير يجب أن يردّ بدون أي خطأ.)

   من الـ OBS console فعّل **الـ versioning** للـ bucket، وأضف lifecycle rule تحذف النسخ القديمة بعد 400 يوم. بهذا لا يستطيع خطأ ما أو مهاجم يصل إلى سيرفر التطبيق أن يمسح السجل التاريخي للـ backups.

4. **على الـ production فقط.** اطبع الـ backup passphrase وسلّمه للمالك ليحفظه في الخزنة. ثم امسح الشاشة.

   ```bash
   sudo cat /opt/yanmu/.backup-passphrase
   ```

5. شغّل التطبيق:

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/deploy.sh
   ```

   الـ build الأول يستغرق من 5 إلى 8 دقائق. وينتهي بالسطر `Done: version <abc1234> is running at https://…`.

6. **على الـ production فقط.** أنشئ حساب المالك. كلمة المرور المؤقتة تظهر مرة واحدة فقط؛ سلّمها للمالك يدًا بيد.

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/create-owner.sh --email owner@example.eg --name "Owner's full name"
   ```

   عند أول تسجيل دخول يفعّل المالك الدخول بخطوتين (two-step sign-in)، ثم يضيف باقي الأشخاص من الإعدادات ← المستخدمون والأدوار (Settings → Users and roles).

7. شغّل الـ timers وتأكد منها:

   ```bash
   sudo systemctl start yanmu-jobs.timer yanmu-backup.timer
   systemctl list-timers 'yanmu-*'
   ```

8. شغّل أول backup يدويًا، ثم اختبار استرجاع (restore test) (القسم 5):

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/backup.sh
   sudo -u yanmu /opt/yanmu/deploy/restore.sh --test latest
   ```

9. اضبط مراقبة الإتاحة (uptime monitor) (القسم 4).

10. **اختياري: التنبيهات عبر الـ push والـ SMS.**
    - الـ Push: شغّل `npx web-push generate-vapid-keys` على جهازك أنت. ضع المفتاحين و`VAPID_SUBJECT=mailto:<it contact>` في `.env`.
    - الـ SMS: المالك يشترك لدى مزوّد SMS مصري؛ ضع `SMS_API_URL` و`SMS_API_KEY` و`SMS_SENDER` الخاصة به في `.env`.
    - ثم أعد التشغيل: `sudo -u yanmu docker compose -f /opt/yanmu/docker-compose.prod.yml up -d app`

    رسائل الـ push والـ SMS لا تحمل إلا نوع التنبيه والفرع، ولا تحمل أسماء أبدًا.

---

## 3. التحديث إلى إصدار جديد (شهريًا، أو عندما يطلب المطوّر)

دائمًا على الـ staging أولًا، ثم على الـ production بعد أن يؤكد المالك أن إصدار الـ staging سليم.

```bash
sudo -u yanmu /opt/yanmu/deploy/deploy.sh            # the latest approved version (main)
sudo -u yanmu /opt/yanmu/deploy/deploy.sh <commit>   # a specific version
```

(الأمر الأول ينشر آخر إصدار معتمد (`main`)، والثاني ينشر إصدارًا محددًا.)

السكربت يقوم بكل ما يلي:

1. يراجع الإعدادات.
2. يعمل build للإصدار الجديد.
3. على الـ production فقط: يعمل backup أولًا. لا backup، لا تحديث.
4. يحدّث قاعدة البيانات.
5. يشغّل الإصدار الجديد.
6. يتأكد أنه يستجيب.

لو لم يستجب الإصدار الجديد، يعيد السكربت الإصدار السابق تلقائيًا. الأفضل أن يتم التحديث بعد الساعة 19:00 بتوقيت القاهرة، بعد إغلاق اليوم؛ التطبيق يتوقف لأقل من دقيقة.

**الـ Rollback** (الإصدار الجديد يعمل لكن فيه مشكلة):

```bash
sudo -u yanmu /opt/yanmu/deploy/rollback.sh
```

هذا يعيد التطبيق فقط. لو قال المطوّر إن تغيير قاعدة البيانات في هذا الإصدار لا يمكن التراجع عنه، فاسترجع backup بالتعاون مع المطوّر بدلًا من ذلك (القسم 5).

**قائمة المراجعة الشهرية** (أول يوم أحد عمل في الشهر، حوالي 30 دقيقة). اكتب التاريخ والنتيجة في سجل السيرفر الذي تحتفظ به للمالك:

- [ ] `sudo apt-get update && sudo apt-get upgrade -y`، ثم أعد التشغيل (reboot) لو كان الملف `/var/run/reboot-required` موجودًا. بعد الـ reboot تأكد أن التطبيق رجع: `curl -fs https://<domain>/api/health`
- [ ] انشر آخر إصدار على الـ staging، ثم على الـ production بعد موافقة المالك.
- [ ] الـ Backups: `sudo -u yanmu /opt/yanmu/deploy/list-backups.sh` يعرض backup الليلة الماضية على المكان الثاني، وسطر "Last good backup" فيه من الليلة الماضية.
- [ ] المساحة: `df -h /` أقل من 80%. الـ images القديمة: `docker image prune -f`
- [ ] الـ Timers: `systemctl list-timers 'yanmu-*'` و`journalctl -u yanmu-jobs -u yanmu-backup --since -2days | tail -50` لا يظهر فيهما أي أخطاء.
- [ ] الشهادة: المتصفح يُظهر علامة القفل؛ Caddy يجدّدها بنفسه.
- [ ] Huawei RDS: الـ backups التلقائية مفعّلة، ومدة الاحتفاظ (retention) لا تقل عن 7 أيام، والـ point-in-time recovery مفعّل.

**كل ربع سنة:** اختبار الاسترجاع (القسم 5). مطلوب بموجب spec §14 ويتم تسجيله.

---

## 4. المراقبة (Monitoring)

- **الـ Health check:** `https://<domain>/api/health` يرجع `{"status":"ok","version":"abc1234"}`. لو التطبيق أو قاعدة البيانات متوقفان، يرجع status 503 مع `{"status":"error",…}`. لا يحتوي على أي بيانات شخصية، لذلك يجوز أن تستدعيه خدمة مراقبة خارجية.
- **مراقبة الإتاحة (Uptime monitor):** استخدم أي خدمة مراقبة (مثلًا الخطة المجانية من UptimeRobot) لتفحص هذا العنوان كل 5 دقائق. اضبطها لتنبّهك أنت والمالك بالإيميل أو الـ SMS بعد فشلين. لا يجب أن تستقبل هذه الخدمة أي شيء غير هذا العنوان.
- **توقّف الـ backups:** اضبط `BACKUP_HEARTBEAT_URL` في `.env` على فحص من نوع "heartbeat" (مثلًا check على healthchecks.io بفترة يوم واحد وفترة سماح ساعتين). الـ backup يزور هذا الرابط بعد كل backup ناجح، وخدمة المراقبة تنبّهك عندما تتوقف هذه الزيارات. لا يُرسَل إلا الزيارة نفسها.
- **أين تبحث:**

  ```bash
  cd /opt/yanmu
  docker compose -f docker-compose.prod.yml ps
  docker compose -f docker-compose.prod.yml logs --tail 200 app
  docker compose -f docker-compose.prod.yml logs --tail 100 caddy
  journalctl -u yanmu-backup -u yanmu-jobs --since today
  cat .deploy/history.log
  ```

  الـ logs فيها أكواد أخطاء وليس بيانات شخصية. لا تنسخها إلى خدمات خارج مصر.

---

## 5. الـ Backups والاسترجاع (Restore)

**ما الذي يتم عمل backup له:**

- **كل ليلة الساعة 02:00 بتوقيت القاهرة:** قاعدة البيانات بالكامل (الأطفال، الأسر، الحسابات المالية، الصور والنماذج الموقّعة، وسجل التعديلات audit log). يُشفَّر بـ AES-256 باستخدام `.backup-passphrase`، ويُتحقَّق منه بقراءته مرة أخرى، ثم يُنسخ إلى `BACKUP_REMOTE`. هذا المكان داخل مصر لكنه ليس على سيرفر التطبيق.
- **مدة الاحتفاظ:** 7 أيام على السيرفر. وعلى الـ remote: كل ليلة من آخر 30 يومًا، بالإضافة إلى أول backup من كل شهر لمدة 12 شهرًا.
- **Huawei RDS يحتفظ أيضًا** بالـ backups التلقائية الخاصة به، مع point-in-time recovery إلى أي ثانية في آخر 7 أيام. هذه أسرع طريقة للرجوع من خطأ حدث اليوم.

**اختبار الاسترجاع (كل ربع سنة، إلزامي):**

```bash
sudo -u yanmu /opt/yanmu/deploy/restore.sh --test latest
```

هذا يسترجع آخر backup في قاعدة بيانات مؤقتة على السيرفر (لا يلمس الـ production). يطبع أعداد السجلات، ثم يحذف قاعدة البيانات المؤقتة. املأ قائمة المراجعة في [RESTORE-TEST.md](RESTORE-TEST.md) (النسخة العربية: [RESTORE-TEST.ar.md](RESTORE-TEST.ar.md)) وأرسلها للمالك.

**استرجاع الـ production** (فقط بعد حادثة، والمطوّر معك على الهاتف):

1. اختر الـ backup مع المطوّر: `sudo -u yanmu /opt/yanmu/deploy/list-backups.sh`
   - على RDS، غالبًا ما يكون الـ point-in-time recovery من الـ RDS console هو الأفضل: الفاقد يكون دقائق وليس ساعات.
2. شغّل:

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/restore.sh --production yanmu-production-<date>.dump.gpg
   ```

   سيطلب منك كتابة الاسم. بعدها يعمل backup احتياطي لقاعدة البيانات بحالتها الحالية، ويوقف التطبيق، ويسترجع، ثم يحدّث قاعدة البيانات لتطابق هذا الإصدار ويشغّل التطبيق.
3. أبلغ المالك بتوقيت الـ backup. كل ما أُدخل بعده يجب إدخاله من جديد. مديرو الفروع يراجعون الحضور والمدفوعات والحوادث لهذا اليوم.

**لو ضاع السيرفر بالكامل:**

1. أنشئ سيرفرًا جديدًا ونفّذ القسم 2، الخطوات من 1 إلى 3 (الإعداد، وعنوان قاعدة البيانات، ومكان الـ backup).
2. بدلًا من الخطوة 4، ضع الـ passphrase الموجود في خزنة المالك مكان الـ passphrase الجديد:

   ```bash
   sudo chmod 600 /opt/yanmu/.backup-passphrase
   sudo -u yanmu nano /opt/yanmu/.backup-passphrase      # replace the content with the passphrase from the safe
   sudo chmod 400 /opt/yanmu/.backup-passphrase
   ```

   (في `nano` استبدل محتوى الملف بالـ passphrase الموجود في الخزنة.)

3. نفّذ الخطوة 5 (`deploy.sh`): تشغّل التطبيق بقاعدة بيانات فارغة.
4. **لا** تنفّذ الخطوة 6 (إنشاء حساب المالك). بدلًا منها، استرجع آخر backup فوق قاعدة البيانات الفارغة:

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/list-backups.sh
   sudo -u yanmu /opt/yanmu/deploy/restore.sh --production yanmu-production-<date>.dump.gpg
   ```

5. وجّه سجل الـ DNS إلى السيرفر الجديد، ثم أكمل القسم 2، الخطوات من 7 إلى 10.

---

## 6. التعامل مع الحوادث (Incident response)

الأوامر التالية التي لا تبدأ بـ `sudo` تُنفَّذ داخل `/opt/yanmu` بالمستخدم `yanmu`. أما الأوامر التي تبدأ بـ `sudo` (الجدار الناري، و`journalctl`، وجمع الأدلة بصلاحيات root) فتُنفَّذ من حساب المسؤول الخاص بك: اخرج أولًا من shell المستخدم `yanmu` بالأمر `exit`. ابدأ بـ:

```bash
cd /opt/yanmu
sudo -iu yanmu bash -c 'cd /opt/yanmu && exec bash'    # a shell as yanmu, in the app folder
```

(السطر الثاني يفتح shell بالمستخدم `yanmu` داخل مجلد التطبيق.)

**الموقع لا يفتح**

1. افحص: `curl -fsS https://<domain>/api/health`، ثم `docker compose -f docker-compose.prod.yml ps`.
2. لو الـ `app` لا يعمل أو حالته ليست healthy، اقرأ `docker compose -f docker-compose.prod.yml logs --tail 200 app`.
   - `"The server will not start until these settings in .env are fixed"`: صحّح السطر الذي تذكره الرسالة.
   - `database: unreachable`: راجع الـ RDS instance من الـ console (أو الـ container المسمّى `db`)، وتأكد أن الـ security group ما زال يسمح للـ ECS.
3. لو تعطّل مباشرة بعد تحديث: `deploy/rollback.sh`.
4. أعد التشغيل: `docker compose -f docker-compose.prod.yml up -d`
5. لو ما زال متوقفًا بعد 30 دقيقة: اتصل بالمطوّر وأبلغ المالك. الموظفون يكملون عملهم على الورق: كشف حضور، ودفتر إيصالات، ونماذج حوادث، ثم تُدخَل لاحقًا.

**المساحة ممتلئة:**

```bash
docker image prune -af   # removes images not in use, including old versions: rollback then needs a rebuild
docker system df
du -sh /var/backups/yanmu
```

(تنبيه: `docker image prune -af` يحذف كل الـ images غير المستخدمة، ومنها الإصدارات القديمة؛ وبعدها يحتاج الـ rollback إلى rebuild.)

**فشل الـ Backup** (لا يوجد `last-success` من الليلة الماضية، أو وصل تنبيه heartbeat):

1. اقرأ `sudo journalctl -u yanmu-backup --since -1day`.
2. شغّل `deploy/backup.sh` يدويًا.
3. الأسباب الشائعة: انتهاء صلاحية بيانات دخول rclone، أو امتلاء الـ bucket، أو أن ملف الـ passphrase غير موجود.

**اشتباه في اختراق أو تسريب بيانات** (قانون 151 لسنة 2020: يجب إخطار الجهة المختصة خلال 72 ساعة):

1. لا تحذف أي شيء. لا تعِد تشغيل السيرفر ولا تعِد بناءه: الأدلة موجودة عليه.
2. أبلغ المالك فورًا. المالك يُبلغ مسؤول حماية البيانات، وهو من يقرر إخطار مركز حماية البيانات الشخصية والأسر.
3. الاحتواء:
   - احجب عنوان المهاجم: `sudo ufw deny from <ip>`.
   - لو اختُرق حساب ما، يُنهي المالك أو مدير الشركة صلاحيته من الإعدادات ← المستخدمون والأدوار (Settings → Users and roles) (وهذا يسجّل خروجه من كل الأجهزة).
   - عند الحاجة، غيّر `BETTER_AUTH_SECRET` في `.env` وأعد تشغيل التطبيق. هذا يسجّل خروج الجميع.
4. اجمع الأدلة للمطوّر، كملفات محفوظة على السيرفر (نفّذها بصلاحية root، `sudo -i`):

   ```bash
   docker compose -f /opt/yanmu/docker-compose.prod.yml logs --since 72h app caddy > /root/incident-$(date +%F)-app.log
   cp /var/log/auth.log /root/incident-$(date +%F)-auth.log
   cp /opt/yanmu/.deploy/history.log /root/incident-$(date +%F)-history.log
   ```

5. حدّد ما الذي تم الوصول إليه. سجل التعديلات في التطبيق (الإعدادات ← سجل التعديلات، Settings → Audit log، للمالك) يوضح من رأى أو غيّر ماذا ومتى. صدّره إلى Excel للفترة الزمنية المطلوبة.
6. اكتب تسلسلًا زمنيًا: ماذا حدث، ومتى تم اكتشافه، وماذا تم فعله.

**شخص فقد هاتفه أو تطبيق المصادقة (authenticator):**

1. المالك أو مدير الشركة يعيد ضبط الدخول بخطوتين أو كلمة المرور لهذا الشخص من الإعدادات ← المستخدمون والأدوار (Settings → Users and roles). هذا يسجّل خروجه من كل الأجهزة.
   - **المالك وحده** يستطيع فعل ذلك لحساب المالك نفسه ولحسابات مديري الشركة.
2. **المالك فقد هاتفه وأكواد الاحتياط (backup codes) معًا**، فلا يستطيع أحد إعادة ضبط حسابه من داخل التطبيق. بعد التحقق من هوية المالك وجهًا لوجه، شغّل على السيرفر:

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/reset-two-step.sh --email owner@example.eg            # two-step sign-in off
   sudo -u yanmu /opt/yanmu/deploy/reset-two-step.sh --email owner@example.eg --password # also a new temporary password
   ```

   (الأمر الأول يوقف الدخول بخطوتين، والثاني يوقفه ويعطي أيضًا كلمة مرور مؤقتة جديدة.)

   المالك يفعّل الدخول بخطوتين من جديد عند تسجيل الدخول التالي. وإعادة الضبط تُسجَّل في سجل التعديلات (audit log).
3. في حالة هاتف فصل مشترك، خيار "انسَني على هذا الهاتف" ("Forget me on this phone") في حسابي (My account) يحذف الـ PIN السريع.
