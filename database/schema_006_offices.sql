-- Roles are now named after the offices women hold in the Fellowship (President, Secretary, Treasurer...).
-- Rename the built-in roles on existing databases; a name an administrator already customised is kept.
UPDATE roles SET name = 'Connexional President' WHERE slug = 'national_admin' AND name = 'National Administrator';
UPDATE roles SET name = 'Provincial President' WHERE slug = 'provincial_admin' AND name = 'Provincial Administrator';
UPDATE roles SET name = 'District President' WHERE slug = 'district_admin' AND name = 'District Administrator';
UPDATE roles SET name = 'Society President' WHERE slug = 'branch_admin' AND name = 'Section Administrator';
UPDATE roles SET name = 'Member' WHERE slug = 'member' AND name = 'General Member';
-- Presidents approve money; the Treasurer records it. Take recording and correcting away from the presidents.
DELETE FROM permission_role
 WHERE role_id IN (SELECT id FROM roles WHERE slug IN ('national_admin', 'provincial_admin', 'district_admin', 'branch_admin'))
   AND permission_id IN (SELECT id FROM permissions WHERE name IN ('finance.record', 'finance.correct'));
-- Society and district presidents may now add units below their own.
INSERT INTO permission_role(role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
 WHERE r.slug = 'branch_admin' AND p.name = 'org.manage'
   AND NOT EXISTS (SELECT 1 FROM permission_role x WHERE x.role_id = r.id AND x.permission_id = p.id);
