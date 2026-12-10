<?php
declare(strict_types=1);

namespace App\Core;

final class Validator
{
    /**
     * Rules: required|sometimes|nullable|string|email|int|numeric|bool|date|datetime|password|in:a,b|min:n|max:n|regex:/../|array
     * Returns only the validated keys (normalised). Throws 422 on failure.
     */
    public static function validate(array $data, array $rules): array
    {
        $out = [];
        $errors = [];
        foreach ($rules as $field => $ruleStr) {
            $rs = explode('|', $ruleStr);
            $has = array_key_exists($field, $data);
            $val = $data[$field] ?? null;
            if (is_string($val)) {
                $val = trim($val);
            }
            $empty = $val === null || $val === '' || $val === [];
            if (!$has && in_array('sometimes', $rs, true)) {
                continue;
            }
            if ($empty) {
                if (in_array('required', $rs, true)) {
                    $errors[$field][] = 'This field is required.';
                } elseif ($has && in_array('nullable', $rs, true)) {
                    $out[$field] = null;
                }
                continue;
            }
            $isNumericRule = in_array('int', $rs, true) || in_array('numeric', $rs, true);
            foreach ($rs as $rule) {
                [$name, $arg] = array_pad(explode(':', $rule, 2), 2, null);
                switch ($name) {
                    case 'string':
                        if (!is_string($val)) {
                            $errors[$field][] = 'Must be text.';
                        } elseif (preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F]/', $val)) {
                            $errors[$field][] = 'Contains invalid characters.';
                        }
                        break;
                    case 'email':
                        if (!is_string($val) || !filter_var($val, FILTER_VALIDATE_EMAIL) || strlen($val) > 190) {
                            $errors[$field][] = 'Must be a valid email address.';
                        } else {
                            $val = strtolower($val);
                        }
                        break;
                    case 'int':
                        if (filter_var($val, FILTER_VALIDATE_INT) === false || is_bool($val)) {
                            $errors[$field][] = 'Must be a whole number.';
                        } else {
                            $val = (int) $val;
                        }
                        break;
                    case 'numeric':
                        if (!is_numeric($val)) {
                            $errors[$field][] = 'Must be a number.';
                        }
                        break;
                    case 'bool':
                        $b = filter_var($val, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
                        if ($b === null) {
                            $errors[$field][] = 'Must be true or false.';
                        } else {
                            $val = $b;
                        }
                        break;
                    case 'date':
                        $d = is_string($val) ? \DateTime::createFromFormat('Y-m-d', $val) : false;
                        if (!$d || $d->format('Y-m-d') !== $val) {
                            $errors[$field][] = 'Must be a date (YYYY-MM-DD).';
                        }
                        break;
                    case 'datetime':
                        $ts = is_string($val) ? strtotime($val) : false;
                        if ($ts === false) {
                            $errors[$field][] = 'Must be a valid date and time.';
                        } else {
                            $val = date('Y-m-d H:i:s', $ts);
                        }
                        break;
                    case 'password':
                        if (!is_string($val) || strlen($val) < 8 || !preg_match('/[A-Za-z]/', $val) || !preg_match('/\d/', $val) || strlen($val) > 200) {
                            $errors[$field][] = 'Password must be at least 8 characters and contain letters and numbers.';
                        }
                        break;
                    case 'in':
                        if (!in_array((string) $val, explode(',', (string) $arg), true)) {
                            $errors[$field][] = 'Must be one of: ' . str_replace(',', ', ', (string) $arg) . '.';
                        }
                        break;
                    case 'min':
                        if ($isNumericRule ? (float) $val < (float) $arg : (is_string($val) && mb_strlen($val) < (int) $arg)) {
                            $errors[$field][] = "Must be at least $arg" . ($isNumericRule ? '.' : ' characters.');
                        }
                        break;
                    case 'max':
                        if ($isNumericRule ? (float) $val > (float) $arg : (is_string($val) && mb_strlen($val) > (int) $arg)) {
                            $errors[$field][] = "Must be at most $arg" . ($isNumericRule ? '.' : ' characters.');
                        }
                        break;
                    case 'regex':
                        if (!is_string($val) || !preg_match($arg, $val)) {
                            $errors[$field][] = 'Format is invalid.';
                        }
                        break;
                    case 'array':
                        if (!is_array($val)) {
                            $errors[$field][] = 'Must be a list.';
                        }
                        break;
                }
            }
            $out[$field] = $val;
        }
        if ($errors) {
            throw new ApiException(422, 'Validation failed', $errors);
        }
        return $out;
    }

    /** "125.50" -> 12550. Rejects negatives, >2 decimals, zero. */
    public static function money(mixed $v, string $field = 'amount'): int
    {
        $s = is_string($v) ? trim($v) : (is_int($v) || is_float($v) ? (string) $v : '');
        if (!preg_match('/^\d{1,12}(\.\d{1,2})?$/', $s)) {
            throw new ApiException(422, 'Validation failed', [$field => ['Must be a positive amount with at most 2 decimals.']]);
        }
        $minor = (int) round(((float) $s) * 100);
        if ($minor <= 0) {
            throw new ApiException(422, 'Validation failed', [$field => ['Amount must be greater than zero.']]);
        }
        return $minor;
    }

    public static function formatMoney(int $minor): string
    {
        return number_format($minor / 100, 2, '.', '');
    }
}
