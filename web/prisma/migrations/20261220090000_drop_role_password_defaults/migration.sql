-- No more default password per role: an administrator types a new account's
-- password, and a forgotten one, directly. Nobody is made to replace it.
DROP TABLE `system_role_password_defaults`;

ALTER TABLE `core_users` DROP COLUMN `must_change_password`;
