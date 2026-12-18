from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0004_logentry_entity_id")]

    operations = [
        migrations.AddField(model_name="membership", name="left_at", field=models.DateTimeField(null=True)),
        migrations.AddField(model_name="membership", name="removed", field=models.BooleanField(default=False)),
    ]
