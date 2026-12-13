<?php
// Плагин «Виртуальная лаборатория Энерджиквантум» для Moodle.
// Описание версии, зависимостей и точки входа модуля.

defined('MOODLE_INTERNAL') || die();

$plugin->component = 'mod_energy';
$plugin->version   = 2026111401;          // YYYYMMDDXX — меняется при каждой сборке плагина
$plugin->release   = '1.4.0';
$plugin->requires  = 2022041900;          // Moodle 4.0 и новее
$plugin->maturity  = MATURITY_STABLE;
$plugin->cron      = 0;
