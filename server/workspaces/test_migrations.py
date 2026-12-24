import uuid

import cbor2
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase

BEFORE, AFTER = (
    ("workspaces", "0003_drop_logentry_control_type"),
    ("workspaces", "0004_logentry_entity_id"),
)


class EntityIdMigrationTests(TransactionTestCase):
    """0004 reads the entity id of changes stored before it from their
    envelopes."""

    def tearDown(self):
        MigrationExecutor(connection).migrate(
            MigrationExecutor(connection).loader.graph.leaf_nodes()
        )

    def test_changes_already_stored_get_their_entity_id(self):
        executor = MigrationExecutor(connection)
        executor.migrate([BEFORE])
        old = executor.loader.project_state([BEFORE]).apps
        ws = old.get_model("workspaces", "Workspace").objects.create(
            id=uuid.uuid4(), kind="household"
        )
        entries = old.get_model("workspaces", "LogEntry").objects
        entity = uuid.uuid4()
        entries.create(
            workspace=ws,
            seq=1,
            kind="control",
            body=cbor2.dumps({"type": "create"}),
            signature=b"",
        )
        entries.create(
            workspace=ws,
            seq=2,
            kind="change",
            body=cbor2.dumps({"entity_id": entity.bytes}),
            signature=b"",
        )
        executor = MigrationExecutor(connection)
        executor.migrate([AFTER])
        rows = (
            executor.loader.project_state([AFTER])
            .apps.get_model("workspaces", "LogEntry")
            .objects
        )
        self.assertEqual(
            dict(rows.filter(workspace_id=ws.id).values_list("seq", "entity_id")),
            {1: None, 2: entity},
        )
