// 공용 숫자 가드의 유한값/정수 판정 회귀 테스트.
import { describe, expect, it } from 'vitest';
import {
  finiteInteger, isFiniteNumber, isNullablePositiveInt, isOptionalNullablePositiveInt,
  isOptionalPositiveInt, isRecord, isSafeIntegerValue, nonNegativeInt, positiveInt,
} from '../../electron/data/number-guards';

describe('number guards', () => {
  it('accepts only finite numbers', () => {
    expect(isFiniteNumber(1.5)).toBe(true);
    expect(isFiniteNumber(0)).toBe(true);
    expect(isFiniteNumber(-12)).toBe(true);
    expect(isFiniteNumber(Number.NaN)).toBe(false);
    expect(isFiniteNumber(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isFiniteNumber('1')).toBe(false);
    expect(isFiniteNumber(null)).toBe(false);
  });

  it('truncates finite numbers to integers or returns null', () => {
    expect(finiteInteger(3.9)).toBe(3);
    expect(finiteInteger(-3.9)).toBe(-3);
    expect(finiteInteger(Number.NaN)).toBeNull();
    expect(finiteInteger('3')).toBeNull();
  });
});

describe('shared payload guards', () => {
  it('matches the canonical record/int/nullability contracts', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(positiveInt(1)).toBe(true);
    expect(positiveInt(0)).toBe(false);
    expect(positiveInt('1')).toBe(false);
    expect(nonNegativeInt(0)).toBe(true);
    expect(nonNegativeInt(-1)).toBe(false);
    expect(isSafeIntegerValue(1.5)).toBe(false);
    expect(isNullablePositiveInt(null)).toBe(true);
    expect(isNullablePositiveInt(undefined)).toBe(false);
    expect(isOptionalPositiveInt(undefined)).toBe(true);
    expect(isOptionalPositiveInt(null)).toBe(false);
    expect(isOptionalNullablePositiveInt(null)).toBe(true);
    expect(isOptionalNullablePositiveInt(undefined)).toBe(true);
    expect(isOptionalNullablePositiveInt(0)).toBe(false);
  });
});
