from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0001_initial")]

    operations = [
        migrations.RenameField(model_name="joinrequest", old_name="mac", new_name="proof"),
        migrations.AlterField(model_name="joinrequest", name="proof", field=models.BinaryField(max_length=64)),
    ]
