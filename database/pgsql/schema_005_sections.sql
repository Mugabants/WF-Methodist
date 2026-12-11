-- "Branch" is now called "Section". Rename the level and the administrator role on existing databases.
-- Only the default names are changed, so a name an administrator already customised is kept.
UPDATE org_unit_types SET name = 'Section'
 WHERE name = 'Branch' AND NOT EXISTS (SELECT 1 FROM org_unit_types WHERE name = 'Section');
UPDATE roles SET name = 'Section Administrator' WHERE slug = 'branch_admin' AND name = 'Branch Administrator';
