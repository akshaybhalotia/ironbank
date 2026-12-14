import uuid

import cbor2
from django.db import migrations, models


def fill(apps, schema_editor):
    """Changes stored before this read their entity id from their envelope, as new ones do on arrival."""
    LogEntry = apps.get_model("workspaces", "LogEntry")
    for row in LogEntry.objects.filter(kind="change", entity_id__isnull=True).only("id", "body").iterator():
        row.entity_id = uuid.UUID(bytes=cbor2.loads(bytes(row.body))["entity_id"])
        row.save(update_fields=["entity_id"])


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0003_drop_logentry_control_type")]

    operations = [
        migrations.AddField(model_name="logentry", name="entity_id", field=models.UUIDField(null=True)),
        migrations.AddIndex(
            model_name="logentry",
            index=models.Index(fields=["workspace", "entity_id", "seq"], name="workspaces__workspa_8d6ad2_idx"),
        ),
        migrations.RunPython(fill, migrations.RunPython.noop),
    ]
