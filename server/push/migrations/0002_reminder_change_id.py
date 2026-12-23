from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("push", "0001_initial")]

    operations = [
        migrations.AddField(model_name="reminder", name="change_id", field=models.UUIDField(db_index=True, null=True)),
    ]
