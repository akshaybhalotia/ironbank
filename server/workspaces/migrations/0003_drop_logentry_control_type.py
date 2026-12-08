from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0002_joinrequest_proof")]

    operations = [migrations.RemoveField(model_name="logentry", name="control_type")]
