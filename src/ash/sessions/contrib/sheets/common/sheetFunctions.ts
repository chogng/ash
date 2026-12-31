import { findLast } from '../../../../base/common/arraysFind.js';
import { parseSheetRange, rangeLabel, type SheetRange } from './sheetCells.js';
import type { NamedRange } from './worksheet.js';
import { localize } from '../../../../nls.js';

export const functionsLabel = localize({ bundle: 'ash.artifacts', key: 'sheetFunctions' }, 'Functions');

export interface SheetFunction {
	readonly name: string;
	readonly signature: string;
	readonly parameters: readonly string[];
	readonly description: string;
	readonly priority?: number;
}

function entry(signature: string, description: string, priority?: number): SheetFunction {
	const open = signature.indexOf('(');
	const parameters = signature.slice(open + 1, -1).split(', ').filter(Boolean);
	return { name: signature.slice(0, open), signature, parameters, description, priority };
}

// Groups preserve the browse order. Lower priorities rank first when typing a formula.
const common = 28;
export const functionGroups = [
	{
		label: localize({ bundle: 'ash.artifacts', key: 'functionGroup.math' }, 'Math'),
		items: [
			entry('SUM(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUM' }, 'Sums numeric values'), 0),
			entry('SUMIF(condition range, condition, [sum range])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUMIF' }, 'Sums values that meet a condition'), 6),
			entry('ROUND(number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ROUND' }, 'Rounds to a specified number of decimal places'), 7),
			entry('SUMIFS(sum range, condition range, condition, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUMIFS' }, 'Sums values that meet all conditions'), 13),
			entry('ABS(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ABS' }, 'Returns the absolute value'), common),
			entry('CEILING(number, [step])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CEILING' }, 'Rounds up to the next multiple of the step'), common),
			entry('EXP(power)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EXP' }, 'Raises e to the given power'), common),
			entry('FLOOR(number, [step])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FLOOR' }, 'Rounds down to a multiple of the step'), common),
			entry('INT(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.INT' }, 'Rounds down to an integer'), common),
			entry('LN(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LN' }, 'Returns the natural logarithm'), common),
			entry('LOG(number, [base])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOG' }, 'Returns a logarithm in the specified base'), common),
			entry('LOG10(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOG10' }, 'Returns the base-10 logarithm'), common),
			entry('MOD(number, divisor)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MOD' }, 'Returns the remainder after division'), common),
			entry('MROUND(number, step)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MROUND' }, 'Rounds to the nearest multiple'), common),
			entry('N(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.N' }, 'Converts a value to a number'), common),
			entry('PI()', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PI' }, 'Returns π'), common),
			entry('POWER(number, power)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.POWER' }, 'Raises a number to a power'), common),
			entry('PRODUCT(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PRODUCT' }, 'Multiplies numeric values'), common),
			entry('QUOTIENT(number, divisor)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.QUOTIENT' }, 'Returns the integer part of a quotient'), common),
			entry('RADIANS(angle)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RADIANS' }, 'Converts degrees to radians'), common),
			entry('RAND()', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RAND' }, 'Returns a random number from 0 up to 1'), common),
			entry('RANDBETWEEN(lowest, highest)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RANDBETWEEN' }, 'Returns a random integer between two limits'), common),
			entry('ROUNDDOWN(number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ROUNDDOWN' }, 'Rounds toward zero'), common),
			entry('ROUNDUP(number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ROUNDUP' }, 'Rounds away from zero'), common),
			entry('SIGN(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SIGN' }, 'Returns −1, 0 or 1 according to the sign'), common),
			entry('SQRT(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SQRT' }, 'Returns the square root'), common),
			entry('SUBTOTAL(function code, range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUBTOTAL' }, 'Calculates a subtotal using a function number'), common),
			entry('SUMPRODUCT(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUMPRODUCT' }, 'Multiplies corresponding values and sums the products'), common),
			entry('SUMSQ(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUMSQ' }, 'Sums the squares of the values'), common),
			entry('TRUNC(number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TRUNC' }, 'Discards digits beyond the specified precision'), common),
			entry('ACOS(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ACOS' }, 'Returns the inverse cosine in radians')),
			entry('ACOSH(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ACOSH' }, 'Returns the inverse hyperbolic cosine')),
			entry('AGGREGATE(function code, skip code, range, …, [position or fraction])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.AGGREGATE' }, 'Aggregates a range with options to ignore errors or hidden rows')),
			entry('ARABIC(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ARABIC' }, 'Converts Roman numerals to a number')),
			entry('ASIN(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ASIN' }, 'Returns the inverse sine in radians')),
			entry('ASINH(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ASINH' }, 'Returns the inverse hyperbolic sine')),
			entry('ATAN(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ATAN' }, 'Returns the inverse tangent in radians')),
			entry('ATAN2(x, y)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ATAN2' }, 'Returns the angle of a point relative to the positive x-axis')),
			entry('ATANH(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ATANH' }, 'Returns the inverse hyperbolic tangent')),
			entry('BASE(number, base, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BASE' }, 'Writes an integer in a given base')),
			entry('BIN2DEC(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BIN2DEC' }, 'Converts binary to decimal')),
			entry('BITAND(number, other number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BITAND' }, 'Applies bitwise AND')),
			entry('BITLSHIFT(number, places)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BITLSHIFT' }, 'Shifts bits to the left')),
			entry('BITOR(number, other number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BITOR' }, 'Applies bitwise OR')),
			entry('BITRSHIFT(number, places)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BITRSHIFT' }, 'Shifts bits to the right')),
			entry('BITXOR(number, other number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BITXOR' }, 'Applies bitwise exclusive OR')),
			entry('CEILING.MATH(number, [step], [mode])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CEILING.MATH' }, 'Rounds up with a choice of direction for negative values')),
			entry('CEILING.PRECISE(number, [step])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CEILING.PRECISE' }, 'Rounds up using the absolute step size')),
			entry('COMBIN(total, chosen)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COMBIN' }, 'Counts combinations without repetition')),
			entry('CONVERT(number, from unit, to unit)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CONVERT' }, 'Converts a quantity between units')),
			entry('COS(angle)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COS' }, 'Returns the cosine of an angle in radians')),
			entry('COSH(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COSH' }, 'Returns the hyperbolic cosine')),
			entry('DEC2BIN(number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DEC2BIN' }, 'Converts decimal to binary')),
			entry('DEC2HEX(number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DEC2HEX' }, 'Converts decimal to hexadecimal')),
			entry('DEC2OCT(number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DEC2OCT' }, 'Converts decimal to octal')),
			entry('DECIMAL(text, base)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DECIMAL' }, 'Converts digits in a specified base to decimal')),
			entry('DEGREES(angle)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DEGREES' }, 'Converts radians to degrees')),
			entry('DPRODUCT(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DPRODUCT' }, 'Multiplies field values in matching records')),
			entry('DSUM(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DSUM' }, 'Sums field values in matching records')),
			entry('ERF(limit, [upper limit])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ERF' }, 'Integrates the error function between two bounds')),
			entry('ERF.PRECISE(limit)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ERF.PRECISE' }, 'Returns the error function at a value')),
			entry('ERFC(limit)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ERFC' }, 'Returns the complementary error function')),
			entry('ERFC.PRECISE(limit)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ERFC.PRECISE' }, 'Returns the complementary error function at a value')),
			entry('EVEN(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EVEN' }, 'Rounds away from zero to an even integer')),
			entry('FACT(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FACT' }, 'Returns the factorial of a number')),
			entry('FLOOR.MATH(number, [step], [mode])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FLOOR.MATH' }, 'Rounds down with a choice of direction for negative values')),
			entry('FLOOR.PRECISE(number, [step])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FLOOR.PRECISE' }, 'Rounds down using the absolute step size')),
			entry('GCD(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GCD' }, 'Finds the greatest common divisor')),
			entry('HEX2DEC(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.HEX2DEC' }, 'Converts hexadecimal to decimal')),
			entry('ISO.CEILING(number, [step])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISO.CEILING' }, 'Rounds toward positive infinity to a multiple')),
			entry('LCM(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LCM' }, 'Finds the least common multiple')),
			entry('MDETERM(range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MDETERM' }, 'Returns the determinant of a square matrix')),
			entry('MINVERSE(range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MINVERSE' }, 'Returns the inverse of a matrix')),
			entry('MMULT(first range, second range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MMULT' }, 'Multiplies two matrices')),
			entry('OCT2DEC(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.OCT2DEC' }, 'Converts octal to decimal')),
			entry('ODD(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ODD' }, 'Rounds away from zero to an odd integer')),
			entry('ROMAN(number, [form])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ROMAN' }, 'Converts a number to Roman numerals')),
			entry('SEQUENCE(rows, [columns], [start], [step])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SEQUENCE' }, 'Generates a sequence of numbers')),
			entry('SIN(angle)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SIN' }, 'Returns the sine of an angle in radians')),
			entry('SINH(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SINH' }, 'Returns the hyperbolic sine')),
			entry('SUMX2MY2(x values, y values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUMX2MY2' }, 'Sums the differences of corresponding squares')),
			entry('SUMX2PY2(x values, y values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUMX2PY2' }, 'Sums the squares of both sets of values')),
			entry('SUMXMY2(x values, y values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUMXMY2' }, 'Sums the squared differences between paired values')),
			entry('TAN(angle)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TAN' }, 'Returns the tangent of an angle in radians')),
			entry('TANH(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TANH' }, 'Returns the hyperbolic tangent')),
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'functionGroup.statistical' }, 'Statistical'),
		items: [
			entry('AVERAGE(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.AVERAGE' }, 'Returns the arithmetic mean'), 1),
			entry('COUNT(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUNT' }, 'Counts numeric values'), 2),
			entry('MIN(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MIN' }, 'Finds the smallest number'), 3),
			entry('MAX(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MAX' }, 'Finds the largest number'), 4),
			entry('COUNTA(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUNTA' }, 'Counts nonempty cells'), 10),
			entry('COUNTIF(condition range, condition)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUNTIF' }, 'Counts cells that meet a condition'), 11),
			entry('COUNTIFS(condition range, condition, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUNTIFS' }, 'Counts rows that meet all conditions'), 12),
			entry('AVERAGEA(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.AVERAGEA' }, 'Averages values including text and booleans'), common),
			entry('AVERAGEIF(condition range, condition, [average range])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.AVERAGEIF' }, 'Averages values that meet a condition'), common),
			entry('AVERAGEIFS(average range, condition range, condition, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.AVERAGEIFS' }, 'Averages values that meet all conditions'), common),
			entry('COUNTBLANK(range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUNTBLANK' }, 'Counts blank cells'), common),
			entry('LARGE(range, position)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LARGE' }, 'Returns the k-th largest value'), common),
			entry('MAXIFS(max range, condition range, condition, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MAXIFS' }, 'Finds the largest value that meets all conditions'), common),
			entry('MEDIAN(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MEDIAN' }, 'Returns the middle value of sorted data'), common),
			entry('MINIFS(min range, condition range, condition, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MINIFS' }, 'Finds the smallest value that meets all conditions'), common),
			entry('MODE(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MODE' }, 'Returns the most frequent number'), common),
			entry('MODE.SNGL(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MODE.SNGL' }, 'Returns a single mode'), common),
			entry('PERCENTILE(range, fraction)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PERCENTILE' }, 'Returns a percentile including the endpoints'), common),
			entry('PERCENTILE.INC(range, fraction)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PERCENTILE.INC' }, 'Returns an inclusive percentile'), common),
			entry('QUARTILE(range, quarter mark)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.QUARTILE' }, 'Returns a quartile including the endpoints'), common),
			entry('QUARTILE.INC(range, quarter mark)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.QUARTILE.INC' }, 'Returns an inclusive quartile'), common),
			entry('RANK(number, range, [order])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RANK' }, 'Ranks a number in a list'), common),
			entry('RANK.EQ(number, range, [order])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RANK.EQ' }, 'Gives equal values the same highest rank'), common),
			entry('SMALL(range, position)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SMALL' }, 'Returns the k-th smallest value'), common),
			entry('STDEV(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.STDEV' }, 'Estimates standard deviation from a sample'), common),
			entry('STDEV.P(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.STDEV.P' }, 'Returns the population standard deviation'), common),
			entry('STDEV.S(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.STDEV.S' }, 'Returns the sample standard deviation'), common),
			entry('STDEVP(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.STDEVP' }, 'Calculates standard deviation for the entire population'), common),
			entry('VAR(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.VAR' }, 'Estimates variance from a sample'), common),
			entry('VAR.P(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.VAR.P' }, 'Returns the population variance'), common),
			entry('VAR.S(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.VAR.S' }, 'Returns the sample variance'), common),
			entry('VARP(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.VARP' }, 'Calculates variance for the entire population'), common),
			entry('AVEDEV(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.AVEDEV' }, 'Averages absolute deviations from the mean')),
			entry('AVERAGE.WEIGHTED(value range, weight range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.AVERAGE.WEIGHTED' }, 'Returns the weighted mean')),
			entry('BETA.DIST(value, alpha, beta, cumulative, [lower bound], [upper bound])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BETA.DIST' }, 'Evaluates the beta distribution')),
			entry('BETA.INV(probability, alpha, beta, [lower bound], [upper bound])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BETA.INV' }, 'Returns a beta distribution quantile')),
			entry('BETADIST(value, alpha, beta, [lower bound], [upper bound])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BETADIST' }, 'Returns cumulative beta probability')),
			entry('BETAINV(probability, alpha, beta, [lower bound], [upper bound])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BETAINV' }, 'Inverts the cumulative beta distribution')),
			entry('BINOM.DIST(successes, trials, probability of success, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BINOM.DIST' }, 'Evaluates the binomial distribution')),
			entry('BINOM.DIST.RANGE(trials, probability of success, fewest successes, [most successes])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BINOM.DIST.RANGE' }, 'Returns binomial probability over a range')),
			entry('BINOM.INV(trials, probability of success, cumulative probability)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BINOM.INV' }, 'Returns a binomial distribution quantile')),
			entry('BINOMDIST(successes, trials, probability of success, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BINOMDIST' }, 'Returns the probability of successes in repeated trials')),
			entry('CHIDIST(value, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHIDIST' }, 'Returns the right-tail chi-square probability')),
			entry('CHIINV(probability, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHIINV' }, 'Inverts the right-tail chi-square probability')),
			entry('CHISQ.DIST(value, degrees of freedom, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHISQ.DIST' }, 'Evaluates the chi-square distribution')),
			entry('CHISQ.DIST.RT(value, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHISQ.DIST.RT' }, 'Returns the upper tail of the chi-square distribution')),
			entry('CHISQ.INV(probability, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHISQ.INV' }, 'Returns a chi-square distribution quantile')),
			entry('CHISQ.INV.RT(probability, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHISQ.INV.RT' }, 'Inverts the upper tail of the chi-square distribution')),
			entry('CHISQ.TEST(actual range, expected range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHISQ.TEST' }, 'Returns the p-value of a chi-square test')),
			entry('CHITEST(actual range, expected range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHITEST' }, 'Tests observed counts against expected counts')),
			entry('CONFIDENCE(significance level, standard deviation, sample size)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CONFIDENCE' }, 'Returns the margin of error for a normal population mean')),
			entry('CONFIDENCE.NORM(significance level, standard deviation, sample size)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CONFIDENCE.NORM' }, 'Uses a normal distribution to calculate a confidence margin')),
			entry('CONFIDENCE.T(significance level, standard deviation, sample size)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CONFIDENCE.T' }, 'Uses a t-distribution to calculate a confidence margin')),
			entry('CORREL(first range, second range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CORREL' }, 'Returns the correlation coefficient of two data sets')),
			entry('COUNTUNIQUE(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUNTUNIQUE' }, 'Counts distinct values')),
			entry('COUNTUNIQUEIFS(count range, condition range, condition, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUNTUNIQUEIFS' }, 'Counts distinct values that meet all conditions')),
			entry('COVAR(first range, second range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COVAR' }, 'Returns the covariance of two populations')),
			entry('COVARIANCE.P(first range, second range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COVARIANCE.P' }, 'Returns the population covariance')),
			entry('COVARIANCE.S(first range, second range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COVARIANCE.S' }, 'Returns the sample covariance')),
			entry('CRITBINOM(trials, probability of success, cumulative probability)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CRITBINOM' }, 'Finds the first success count reaching a cumulative probability')),
			entry('DAVERAGE(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DAVERAGE' }, 'Averages field values in matching records')),
			entry('DCOUNT(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DCOUNT' }, 'Counts numeric fields in matching records')),
			entry('DCOUNTA(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DCOUNTA' }, 'Counts nonempty fields in matching records')),
			entry('DEVSQ(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DEVSQ' }, 'Sums squared deviations from the mean')),
			entry('DMAX(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DMAX' }, 'Finds the largest field value in matching records')),
			entry('DMIN(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DMIN' }, 'Finds the smallest field value in matching records')),
			entry('DSTDEV(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DSTDEV' }, 'Estimates standard deviation for matching records')),
			entry('DSTDEVP(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DSTDEVP' }, 'Returns population standard deviation for matching records')),
			entry('DVAR(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DVAR' }, 'Estimates variance for matching records')),
			entry('DVARP(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DVARP' }, 'Returns population variance for matching records')),
			entry('EXPON.DIST(value, rate, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EXPON.DIST' }, 'Evaluates the exponential distribution')),
			entry('EXPONDIST(value, rate, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EXPONDIST' }, 'Returns exponential probability or density')),
			entry('F.DIST(value, numerator degrees of freedom, denominator degrees of freedom, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.F.DIST' }, 'Evaluates the F-distribution')),
			entry('F.DIST.RT(value, numerator degrees of freedom, denominator degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.F.DIST.RT' }, 'Returns the right-tail F probability')),
			entry('F.INV(probability, numerator degrees of freedom, denominator degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.F.INV' }, 'Returns an F-distribution quantile')),
			entry('F.INV.RT(probability, numerator degrees of freedom, denominator degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.F.INV.RT' }, 'Inverts the right-tail F probability')),
			entry('F.TEST(first range, second range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.F.TEST' }, 'Tests whether two samples have equal variances')),
			entry('FDIST(value, numerator degrees of freedom, denominator degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FDIST' }, 'Returns the upper tail of the F-distribution')),
			entry('FINV(probability, numerator degrees of freedom, denominator degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FINV' }, 'Inverts the upper tail of the F-distribution')),
			entry('FISHER(correlation)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FISHER' }, 'Applies the Fisher transformation')),
			entry('FISHERINV(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FISHERINV' }, 'Reverses the Fisher transformation')),
			entry('FORECAST(x, y values, x values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FORECAST' }, 'Predicts a value from a linear trend')),
			entry('FORECAST.LINEAR(x, y values, x values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FORECAST.LINEAR' }, 'Uses linear regression to predict a value')),
			entry('FREQUENCY(value range, limit range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FREQUENCY' }, 'Counts values in each interval')),
			entry('FTEST(first range, second range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FTEST' }, 'Returns the two-tailed probability of an F-test')),
			entry('GAMMA(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GAMMA' }, 'Evaluates the gamma function')),
			entry('GAMMA.DIST(value, shape, scale, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GAMMA.DIST' }, 'Evaluates the gamma distribution')),
			entry('GAMMA.INV(probability, shape, scale)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GAMMA.INV' }, 'Returns a gamma distribution quantile')),
			entry('GAMMADIST(value, shape, scale, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GAMMADIST' }, 'Returns gamma probability or density')),
			entry('GAMMAINV(probability, shape, scale)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GAMMAINV' }, 'Inverts the cumulative gamma distribution')),
			entry('GAMMALN(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GAMMALN' }, 'Returns the natural logarithm of the gamma function')),
			entry('GAMMALN.PRECISE(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GAMMALN.PRECISE' }, 'Returns the log gamma value')),
			entry('GEOMEAN(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GEOMEAN' }, 'Returns the geometric mean')),
			entry('GROWTH(y values, [x values], [new x values], [use constant])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.GROWTH' }, 'Fits an exponential growth curve and predicts values')),
			entry('HARMEAN(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.HARMEAN' }, 'Returns the harmonic mean')),
			entry('HYPGEOM.DIST(successes in sample, sample size, successes in population, population size, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.HYPGEOM.DIST' }, 'Evaluates the hypergeometric distribution')),
			entry('HYPGEOMDIST(successes in sample, sample size, successes in population, population size)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.HYPGEOMDIST' }, 'Returns probability for sampling without replacement')),
			entry('INTERCEPT(y values, x values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.INTERCEPT' }, 'Returns the y-intercept of a regression line')),
			entry('KURT(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.KURT' }, 'Returns the excess kurtosis of a sample')),
			entry('LINEST(y values, [x values], [use constant], [add statistics])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LINEST' }, 'Fits a linear model by least squares')),
			entry('LOGEST(y values, [x values], [use constant], [add statistics])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOGEST' }, 'Fits an exponential regression model')),
			entry('LOGINV(probability, mean, standard deviation)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOGINV' }, 'Inverts the cumulative lognormal distribution')),
			entry('LOGNORM.DIST(value, mean, standard deviation, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOGNORM.DIST' }, 'Evaluates the lognormal distribution')),
			entry('LOGNORM.INV(probability, mean, standard deviation)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOGNORM.INV' }, 'Returns a lognormal distribution quantile')),
			entry('LOGNORMDIST(value, mean, standard deviation)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOGNORMDIST' }, 'Returns cumulative lognormal probability')),
			entry('MAXA(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MAXA' }, 'Finds the maximum including text and booleans')),
			entry('MINA(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MINA' }, 'Finds the minimum including text and booleans')),
			entry('MODE.MULT(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MODE.MULT' }, 'Returns all modes in a data set')),
			entry('NEGBINOM.DIST(failures, successes, probability of success, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NEGBINOM.DIST' }, 'Evaluates the negative binomial distribution')),
			entry('NEGBINOMDIST(failures, successes, probability of success)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NEGBINOMDIST' }, 'Returns the probability of a given number of failures')),
			entry('NORM.DIST(value, mean, standard deviation, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NORM.DIST' }, 'Evaluates the normal distribution')),
			entry('NORM.INV(probability, mean, standard deviation)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NORM.INV' }, 'Returns a normal distribution quantile')),
			entry('NORM.S.DIST(z score, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NORM.S.DIST' }, 'Evaluates the standard normal distribution')),
			entry('NORM.S.INV(probability)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NORM.S.INV' }, 'Returns a standard normal quantile')),
			entry('NORMDIST(value, mean, standard deviation, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NORMDIST' }, 'Returns normal probability or density')),
			entry('NORMINV(probability, mean, standard deviation)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NORMINV' }, 'Inverts the cumulative normal distribution')),
			entry('NORMSDIST(z score)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NORMSDIST' }, 'Returns cumulative standard normal probability')),
			entry('NORMSINV(probability)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NORMSINV' }, 'Inverts the standard normal distribution')),
			entry('PEARSON(first range, second range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PEARSON' }, 'Returns the Pearson correlation coefficient')),
			entry('PERCENTILE.EXC(range, fraction)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PERCENTILE.EXC' }, 'Returns a percentile excluding the endpoints')),
			entry('PERCENTRANK(range, number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PERCENTRANK' }, 'Returns the relative rank as a fraction')),
			entry('PERCENTRANK.EXC(range, number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PERCENTRANK.EXC' }, 'Returns the percentile rank excluding endpoints')),
			entry('PERCENTRANK.INC(range, number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PERCENTRANK.INC' }, 'Returns the percentile rank including endpoints')),
			entry('PERMUT(total, chosen)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PERMUT' }, 'Counts ordered selections without replacement')),
			entry('POISSON(events, mean, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.POISSON' }, 'Returns the probability of a number of events')),
			entry('POISSON.DIST(events, mean, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.POISSON.DIST' }, 'Evaluates the Poisson distribution')),
			entry('PROB(value range, probability range, lower limit, [upper limit])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PROB' }, 'Sums probabilities within specified bounds')),
			entry('QUARTILE.EXC(range, quarter mark)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.QUARTILE.EXC' }, 'Returns a quartile excluding endpoints')),
			entry('RANK.AVG(number, range, [order])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RANK.AVG' }, 'Assigns tied values their average rank')),
			entry('RSQ(y values, x values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RSQ' }, 'Squares the Pearson correlation coefficient')),
			entry('SKEW(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SKEW' }, 'Returns the skewness of a sample')),
			entry('SKEW.P(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SKEW.P' }, 'Returns the skewness of a population')),
			entry('SLOPE(y values, x values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SLOPE' }, 'Returns the slope of a regression line')),
			entry('SPARKLINE(range, [options])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SPARKLINE' }, 'Draws a small chart in a cell')),
			entry('STANDARDIZE(number, mean, standard deviation)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.STANDARDIZE' }, 'Converts a value to a z-score')),
			entry('STEYX(y values, x values)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.STEYX' }, 'Estimates the standard error of a predicted y-value')),
			entry('T.DIST(value, degrees of freedom, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.T.DIST' }, 'Evaluates the Student t-distribution')),
			entry('T.DIST.2T(value, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.T.DIST.2T' }, 'Returns a two-tailed t probability')),
			entry('T.DIST.RT(value, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.T.DIST.RT' }, 'Returns a right-tailed t probability')),
			entry('T.INV(probability, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.T.INV' }, 'Returns a t-distribution quantile')),
			entry('T.INV.2T(probability, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.T.INV.2T' }, 'Returns a two-tailed critical t value')),
			entry('T.TEST(first range, second range, tails, test type)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.T.TEST' }, 'Returns the p-value of a t-test')),
			entry('TDIST(value, degrees of freedom, tails)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TDIST' }, 'Returns a one-tailed or two-tailed t probability')),
			entry('TINV(probability, degrees of freedom)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TINV' }, 'Inverts the two-tailed t probability')),
			entry('TREND(y values, [x values], [new x values], [use constant])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TREND' }, 'Predicts values along a fitted straight line')),
			entry('TRIMMEAN(range, fraction)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TRIMMEAN' }, 'Averages values after excluding the extremes')),
			entry('TTEST(first range, second range, tails, test type)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TTEST' }, 'Compares sample means using a t-test')),
			entry('WEIBULL(value, shape, scale, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.WEIBULL' }, 'Returns Weibull probability or density')),
			entry('WEIBULL.DIST(value, shape, scale, cumulative)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.WEIBULL.DIST' }, 'Evaluates the Weibull distribution')),
			entry('Z.TEST(range, value, [standard deviation])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.Z.TEST' }, 'Returns the one-tailed p-value of a z-test')),
			entry('ZTEST(range, value, [standard deviation])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ZTEST' }, 'Tests a sample mean against a specified value')),
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'functionGroup.logical' }, 'Logical'),
		items: [
			entry('IF(test, then, [else])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.IF' }, 'Chooses one of two results based on a test'), 5),
			entry('IFERROR(value, [if error])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.IFERROR' }, 'Returns a fallback when a calculation fails'), 14),
			entry('AND(test, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.AND' }, 'Tests whether all conditions are true'), 24),
			entry('OR(test, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.OR' }, 'Tests whether any condition is true'), 25),
			entry('NOT(test)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NOT' }, 'Reverses a logical value'), 26),
			entry('FALSE()', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FALSE' }, 'Returns the logical value FALSE'), common),
			entry('IFNA(value, if not available)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.IFNA' }, 'Returns a fallback for #N/A'), common),
			entry('IFS(test, then, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.IFS' }, 'Returns the result for the first true condition'), common),
			entry('ISBLANK(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISBLANK' }, 'Tests whether a cell is empty'), common),
			entry('ISERR(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISERR' }, 'Tests for any error except #N/A'), common),
			entry('ISERROR(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISERROR' }, 'Tests for any error'), common),
			entry('ISEVEN(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISEVEN' }, 'Tests whether a number is even'), common),
			entry('ISLOGICAL(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISLOGICAL' }, 'Tests for TRUE or FALSE'), common),
			entry('ISNA(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISNA' }, 'Tests for the #N/A error'), common),
			entry('ISNUMBER(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISNUMBER' }, 'Tests whether a value is numeric'), common),
			entry('ISODD(number)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISODD' }, 'Tests whether a number is odd'), common),
			entry('ISTEXT(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISTEXT' }, 'Tests whether a value is text'), common),
			entry('LET(name, value, …, formula)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LET' }, 'Names intermediate values for use in a formula'), common),
			entry('NA()', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NA' }, 'Returns the #N/A error'), common),
			entry('SWITCH(value, case, result, …, [default])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SWITCH' }, 'Matches a value to the first applicable case'), common),
			entry('TRUE()', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TRUE' }, 'Returns the logical value TRUE'), common),
			entry('XOR(test, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.XOR' }, 'Returns TRUE for an odd number of true conditions'), common),
			entry('ERROR.TYPE(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ERROR.TYPE' }, 'Identifies an error by its numeric code')),
			entry('ISBETWEEN(value, lower value, upper value, [include lower], [include upper])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISBETWEEN' }, 'Checks whether a value lies between two bounds')),
			entry('ISEMAIL(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISEMAIL' }, 'Checks the format of an email address')),
			entry('ISFORMULA(cell)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISFORMULA' }, 'Tests whether a cell contains a formula')),
			entry('ISNONTEXT(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISNONTEXT' }, 'Tests for a value other than text')),
			entry('ISURL(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISURL' }, 'Checks the format of a URL')),
			entry('LAMBDA(name, …, formula)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LAMBDA' }, 'Defines a function with named parameters')),
			entry('TYPE(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TYPE' }, 'Returns a code for the data type')),
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'functionGroup.lookup' }, 'Lookup'),
		items: [
			entry('XLOOKUP(value, lookup range, result range, [if not found], [match mode], [search mode])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.XLOOKUP' }, 'Finds a match and returns its corresponding value'), 8),
			entry('VLOOKUP(value, range, column, [sorted])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.VLOOKUP' }, 'Searches the first column and returns a value from the same row'), 9),
			entry('INDEX(range, row, [column])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.INDEX' }, 'Returns a value at a row and column in a range'), 15),
			entry('MATCH(value, range, [match type])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MATCH' }, 'Finds the position of a value in a range'), 16),
			entry('UNIQUE(range, [by column], [exactly once])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.UNIQUE' }, 'Returns distinct rows or columns'), 17),
			entry('CHOOSE(position, value, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHOOSE' }, 'Selects a value by its position'), common),
			entry('COLUMN([cell])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COLUMN' }, 'Returns the column number of a reference'), common),
			entry('COLUMNS(range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COLUMNS' }, 'Counts columns in a range'), common),
			entry('FILTER(range, include, …, [if empty])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FILTER' }, 'Keeps rows or columns that meet a condition'), common),
			entry('HLOOKUP(value, range, row, [sorted])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.HLOOKUP' }, 'Searches the first row and returns a value from the same column'), common),
			entry('HSTACK(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.HSTACK' }, 'Joins ranges side by side'), common),
			entry('HYPERLINK(link, [text])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.HYPERLINK' }, 'Creates a link with optional display text'), common),
			entry('LOOKUP(value, sorted range, [result range])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOOKUP' }, 'Looks up a value in sorted data'), common),
			entry('ROW([cell])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ROW' }, 'Returns the row number of a reference'), common),
			entry('ROWS(range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ROWS' }, 'Counts rows in a range'), common),
			entry('SORT(range, [column], [order], [by column])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SORT' }, 'Sorts a range by row or column'), common),
			entry('SORTN(range, [count], [ties], [column], [order])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SORTN' }, 'Returns the first entries after sorting'), common),
			entry('TRANSPOSE(range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TRANSPOSE' }, 'Swaps rows and columns'), common),
			entry('VSTACK(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.VSTACK' }, 'Stacks ranges vertically'), common),
			entry('XMATCH(value, range, [match mode], [search mode])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.XMATCH' }, 'Finds a position with configurable matching and search order'), common),
			entry('ADDRESS(row, column, [absolute or relative], [column as letters], [sheet name])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ADDRESS' }, 'Builds a cell address from row and column numbers')),
			entry('ARRAYFORMULA(formula)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ARRAYFORMULA' }, 'Applies a formula to an array of values')),
			entry('ARRAY_CONSTRAIN(range, rows, columns)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ARRAY_CONSTRAIN' }, 'Limits the number of rows and columns in an array')),
			entry('BYCOL(range, lambda)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BYCOL' }, 'Applies a function to each column')),
			entry('BYROW(range, lambda)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.BYROW' }, 'Applies a function to each row')),
			entry('CHOOSECOLS(range, column, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHOOSECOLS' }, 'Selects columns by position')),
			entry('CHOOSEROWS(range, row, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHOOSEROWS' }, 'Selects rows by position')),
			entry('DGET(table, column, condition table)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DGET' }, 'Returns a field from the one matching record')),
			entry('DROP(range, rows, [columns])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DROP' }, 'Removes rows or columns from either end')),
			entry('FLATTEN(range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FLATTEN' }, 'Combines values into a single column')),
			entry('MAP(range, …, lambda)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MAP' }, 'Applies a function to corresponding array values')),
			entry('SORTBY(range, sort range, [order], [second sort range], [second order], [third sort range], [third order])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SORTBY' }, 'Sorts a range by values in other ranges')),
			entry('TAKE(range, rows, [columns])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TAKE' }, 'Keeps rows or columns from either end')),
			entry('TOCOL(range, [skip], [by column])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TOCOL' }, 'Reshapes a range into one column')),
			entry('TOROW(range, [skip], [by column])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TOROW' }, 'Reshapes a range into one row')),
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'functionGroup.text' }, 'Text'),
		items: [
			entry('TEXT(value, format)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TEXT' }, 'Formats a number as text using a pattern'), 23),
			entry('CHAR(code)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CHAR' }, 'Returns the character for a numeric code'), common),
			entry('CLEAN(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CLEAN' }, 'Removes nonprinting characters'), common),
			entry('CODE(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CODE' }, 'Returns the code of the first character'), common),
			entry('CONCAT(text, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CONCAT' }, 'Joins text and ranges'), common),
			entry('CONCATENATE(text, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CONCATENATE' }, 'Combines multiple pieces of text'), common),
			entry('EXACT(text, other text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EXACT' }, 'Compares text with case sensitivity'), common),
			entry('FIND(text to find, text, [start])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FIND' }, 'Finds a case-sensitive text position'), common),
			entry('LEFT(text, [count])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LEFT' }, 'Extracts characters from the start'), common),
			entry('LEN(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LEN' }, 'Counts characters in text'), common),
			entry('LOWER(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.LOWER' }, 'Converts letters to lowercase'), common),
			entry('MID(text, start, count)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MID' }, 'Extracts text from a specified position'), common),
			entry('PROPER(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PROPER' }, 'Capitalizes the first letter of each word'), common),
			entry('REGEXEXTRACT(text, regular expression)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.REGEXEXTRACT' }, 'Extracts text matching a regular expression'), common),
			entry('REGEXMATCH(text, regular expression)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.REGEXMATCH' }, 'Checks for a regular expression match'), common),
			entry('REGEXREPLACE(text, regular expression, new text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.REGEXREPLACE' }, 'Replaces text matching a regular expression'), common),
			entry('REPLACE(text, start, count, new text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.REPLACE' }, 'Replaces characters by position and length'), common),
			entry('REPT(text, times)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.REPT' }, 'Repeats text a given number of times'), common),
			entry('RIGHT(text, [count])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RIGHT' }, 'Extracts characters from the end'), common),
			entry('SEARCH(text to find, text, [start])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SEARCH' }, 'Finds text without regard to case'), common),
			entry('SPLIT(text, separator, [split at each character], [skip empty])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SPLIT' }, 'Splits text at a delimiter'), common),
			entry('SUBSTITUTE(text, old text, new text, [which match])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SUBSTITUTE' }, 'Substitutes new text for matching text'), common),
			entry('T(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.T' }, 'Returns text or an empty string for other values'), common),
			entry('TEXTJOIN(separator, skip empty, text, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TEXTJOIN' }, 'Joins text with a delimiter and can skip blanks'), common),
			entry('TRIM(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TRIM' }, 'Removes extra spaces'), common),
			entry('UNICHAR(code)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.UNICHAR' }, 'Returns a character for a Unicode code point'), common),
			entry('UNICODE(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.UNICODE' }, 'Returns the first character’s Unicode code point'), common),
			entry('UPPER(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.UPPER' }, 'Converts letters to uppercase'), common),
			entry('VALUE(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.VALUE' }, 'Parses a number from text'), common),
			entry('DOLLAR(number, [places])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DOLLAR' }, 'Formats a number as currency text')),
			entry('ENCODEURL(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ENCODEURL' }, 'Encodes text for use in a URL')),
			entry('FIXED(number, [places], [no thousands separators])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FIXED' }, 'Formats a number with fixed decimal places')),
			entry('JOIN(separator, text, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.JOIN' }, 'Combines values with a separator')),
			entry('NUMBERVALUE(text, [decimal separator], [group separator])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NUMBERVALUE' }, 'Parses text with specified decimal and grouping separators')),
			entry('REGEXTEST(text, regular expression, [ignore case])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.REGEXTEST' }, 'Tests text against a regular expression')),
			entry('TEXTAFTER(text, separator, [which match], [ignore case], [end as separator], [if not found])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TEXTAFTER' }, 'Returns text following a delimiter')),
			entry('TEXTBEFORE(text, separator, [which match], [ignore case], [end as separator], [if not found])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TEXTBEFORE' }, 'Returns text preceding a delimiter')),
			entry('TEXTSPLIT(text, column separator, [row separator], [skip empty], [ignore case], [fill with])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TEXTSPLIT' }, 'Splits text into rows and columns')),
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'functionGroup.dateAndTime' }, 'Date and time'),
		items: [
			entry('TODAY()', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TODAY' }, 'Returns the current date'), 18),
			entry('NOW()', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NOW' }, 'Returns the current date and time'), 19),
			entry('DATE(year, month, day)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DATE' }, 'Builds a date from a year, month and day'), 20),
			entry('MONTH(date)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MONTH' }, 'Returns the month of a date'), 21),
			entry('YEAR(date)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.YEAR' }, 'Returns the year of a date'), 22),
			entry('DATEDIF(start date, end date, unit)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DATEDIF' }, 'Counts complete time units between dates'), common),
			entry('DATEVALUE(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DATEVALUE' }, 'Converts date text to a serial number'), common),
			entry('DAY(date)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DAY' }, 'Returns the day of the month'), common),
			entry('DAYS(end date, start date)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DAYS' }, 'Counts days between dates'), common),
			entry('DAYS360(start date, end date, [method])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DAYS360' }, 'Counts days using a 360-day year'), common),
			entry('EDATE(start date, months)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EDATE' }, 'Shifts a date by a number of months'), common),
			entry('EOMONTH(start date, months)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EOMONTH' }, 'Returns the final day of the target month'), common),
			entry('HOUR(time)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.HOUR' }, 'Returns the hour of a time'), common),
			entry('ISOWEEKNUM(date)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISOWEEKNUM' }, 'Returns the ISO week number'), common),
			entry('MINUTE(time)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MINUTE' }, 'Returns the minute of a time'), common),
			entry('NETWORKDAYS(start date, end date, [holidays])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NETWORKDAYS' }, 'Counts working days excluding weekends and holidays'), common),
			entry('SECOND(time)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SECOND' }, 'Returns the second of a time'), common),
			entry('TIME(hour, minute, second)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TIME' }, 'Builds a time from hours, minutes and seconds'), common),
			entry('TIMEVALUE(text)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TIMEVALUE' }, 'Converts time text to a fraction of a day'), common),
			entry('WEEKDAY(date, [week start])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.WEEKDAY' }, 'Returns the day of the week as a number'), common),
			entry('WEEKNUM(date, [week start])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.WEEKNUM' }, 'Returns the week number within a year'), common),
			entry('WORKDAY(start date, days, [holidays])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.WORKDAY' }, 'Shifts a date by a number of working days'), common),
			entry('EPOCHTODATE(timestamp, [unit])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EPOCHTODATE' }, 'Converts a Unix timestamp to a UTC date and time')),
			entry('NETWORKDAYS.INTL(start date, end date, [weekend], [holidays])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NETWORKDAYS.INTL' }, 'Counts working days with custom weekends')),
			entry('TO_DATE(value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TO_DATE' }, 'Converts a serial number to a date')),
			entry('WORKDAY.INTL(start date, days, [weekend], [holidays])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.WORKDAY.INTL' }, 'Shifts a date using a custom working week')),
			entry('YEARFRAC(start date, end date, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.YEARFRAC' }, 'Returns the fraction of a year between dates')),
		],
	},
	{
		financial: true,
		label: localize({ bundle: 'ash.artifacts', key: 'functionGroup.financial' }, 'Financial'),
		items: [
			entry('NPV(rate, value range, …)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NPV' }, 'Discounts periodic cash flows to their net present value'), 27),
			entry('CUMIPMT(rate, periods, present value, first period, last period, when due)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CUMIPMT' }, 'Totals interest paid over a set of periods'), common),
			entry('CUMPRINC(rate, periods, present value, first period, last period, when due)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.CUMPRINC' }, 'Totals principal repaid over a set of periods'), common),
			entry('FV(rate, periods, payment, [present value], [when due])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FV' }, 'Returns the future value of an investment'), common),
			entry('IPMT(rate, which period, periods, present value, [future value], [when due])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.IPMT' }, 'Returns interest due for one period'), common),
			entry('IRR(value range, [guess])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.IRR' }, 'Finds the internal rate of return for periodic cash flows'), common),
			entry('MIRR(value range, finance rate, reinvest rate)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MIRR' }, 'Adjusts the internal rate of return for financing and reinvestment'), common),
			entry('NPER(rate, payment, present value, [future value], [when due])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NPER' }, 'Calculates the number of payment periods'), common),
			entry('PMT(rate, periods, present value, [future value], [when due])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PMT' }, 'Calculates a fixed periodic payment'), common),
			entry('PPMT(rate, which period, periods, present value, [future value], [when due])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PPMT' }, 'Returns principal due for one period'), common),
			entry('PV(rate, periods, payment, [future value], [when due])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PV' }, 'Returns the present value of future payments'), common),
			entry('RATE(periods, payment, present value, [future value], [when due], [guess])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RATE' }, 'Finds the interest rate per period'), common),
			entry('SLN(cost, end value, life)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SLN' }, 'Calculates straight-line depreciation'), common),
			entry('XIRR(value range, date range, [guess])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.XIRR' }, 'Finds the internal rate of return for dated cash flows'), common),
			entry('XNPV(yearly rate, value range, date range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.XNPV' }, 'Discounts dated cash flows to their net present value'), common),
			entry('ACCRINT(issue date, first interest date, settlement date, yearly rate, face value, payments per year, [day count basis], [from issue])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ACCRINT' }, 'Calculates accrued interest on a security with periodic payments')),
			entry('ACCRINTM(issue date, settlement date, yearly rate, face value, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ACCRINTM' }, 'Calculates accrued interest on a security that pays at maturity')),
			entry('COUPDAYBS(settlement date, maturity date, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUPDAYBS' }, 'Counts days from the coupon period start to settlement')),
			entry('COUPDAYS(settlement date, maturity date, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUPDAYS' }, 'Counts days in the coupon period containing settlement')),
			entry('COUPDAYSNC(settlement date, maturity date, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUPDAYSNC' }, 'Counts days from settlement to the next coupon')),
			entry('COUPNCD(settlement date, maturity date, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUPNCD' }, 'Returns the next coupon date after settlement')),
			entry('COUPNUM(settlement date, maturity date, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUPNUM' }, 'Counts coupons from settlement to maturity')),
			entry('COUPPCD(settlement date, maturity date, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.COUPPCD' }, 'Returns the last coupon date before settlement')),
			entry('DB(cost, end value, life, which period, [months in first year])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DB' }, 'Calculates fixed declining-balance depreciation')),
			entry('DDB(cost, end value, life, which period, [factor])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DDB' }, 'Calculates accelerated declining-balance depreciation')),
			entry('DISC(settlement date, maturity date, price, redemption value, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DISC' }, 'Returns a security’s discount rate')),
			entry('DOLLARDE(price, denominator)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DOLLARDE' }, 'Converts a fractional price to decimal notation')),
			entry('DOLLARFR(price, denominator)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DOLLARFR' }, 'Converts a decimal price to fractional notation')),
			entry('DURATION(settlement date, maturity date, yearly rate, yield, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.DURATION' }, 'Calculates Macaulay duration')),
			entry('EFFECT(nominal rate, periods per year)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.EFFECT' }, 'Converts a nominal rate to an effective annual rate')),
			entry('FVSCHEDULE(present value, rate range)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.FVSCHEDULE' }, 'Applies successive interest rates to a principal')),
			entry('INTRATE(settlement date, maturity date, investment, redemption value, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.INTRATE' }, 'Returns the interest rate of a fully invested security')),
			entry('ISPMT(rate, parts paid, periods, present value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.ISPMT' }, 'Calculates interest for equal principal payments')),
			entry('MDURATION(settlement date, maturity date, yearly rate, yield, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.MDURATION' }, 'Returns the modified duration of a security')),
			entry('NOMINAL(effective rate, periods per year)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.NOMINAL' }, 'Converts an effective rate to a nominal annual rate')),
			entry('PDURATION(rate, present value, future value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PDURATION' }, 'Counts periods needed to reach a target value')),
			entry('PRICE(settlement date, maturity date, yearly rate, yield, redemption value, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PRICE' }, 'Prices a periodic coupon security per 100 of face value')),
			entry('PRICEDISC(settlement date, maturity date, discount rate, redemption value, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PRICEDISC' }, 'Prices a discounted security per 100 of face value')),
			entry('PRICEMAT(settlement date, maturity date, issue date, yearly rate, yield, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.PRICEMAT' }, 'Prices a security that pays interest at maturity')),
			entry('RECEIVED(settlement date, maturity date, investment, discount rate, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RECEIVED' }, 'Calculates the amount received at maturity')),
			entry('RRI(periods, present value, future value)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.RRI' }, 'Returns the equivalent growth rate per period')),
			entry('SYD(cost, end value, life, which period)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.SYD' }, 'Calculates depreciation by the sum-of-years’ digits method')),
			entry('TBILLEQ(settlement date, maturity date, discount rate)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TBILLEQ' }, 'Returns the bond-equivalent yield of a Treasury bill')),
			entry('TBILLPRICE(settlement date, maturity date, discount rate)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TBILLPRICE' }, 'Prices a Treasury bill per 100 of face value')),
			entry('TBILLYIELD(settlement date, maturity date, price)', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.TBILLYIELD' }, 'Returns the yield of a Treasury bill')),
			entry('VDB(cost, end value, life, start period, end period, [factor], [keep declining])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.VDB' }, 'Calculates depreciation using a variable declining balance')),
			entry('YIELD(settlement date, maturity date, yearly rate, price, redemption value, payments per year, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.YIELD' }, 'Returns the yield of a periodic coupon security')),
			entry('YIELDDISC(settlement date, maturity date, price, redemption value, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.YIELDDISC' }, 'Returns the yield of a discounted security')),
			entry('YIELDMAT(settlement date, maturity date, issue date, yearly rate, price, [day count basis])', localize({ bundle: 'ash.artifacts', key: 'sheetFunction.YIELDMAT' }, 'Returns the annual yield of a security paying interest at maturity')),
		],
	},
];

const ranked = functionGroups.flatMap(group => group.items).sort((a, b) =>
	(a.priority ?? Infinity) - (b.priority ?? Infinity) || (a.name < b.name ? -1 : 1));
const frequent = ranked.filter(item => item.priority !== undefined);
const remaining = ranked.filter(item => item.priority === undefined);

export function suggestFunctions(prefix: string): SheetFunction[] {
	const query = prefix.toUpperCase();
	if (!query) return [];
	const matchSubstring = /^[A-Z]{3,}$/u.test(query);
	const matches = (items: SheetFunction[]) => {
		const starts = items.filter(item => item.name.startsWith(query));
		return matchSubstring ? starts.concat(items.filter(item => item.name.indexOf(query) > 0)) : starts;
	};
	const first = matches(frequent);
	if (query.length === 1) return first;
	const rest = matches(remaining);
	// An exact match from the less frequent group takes precedence over partial matches.
	return rest[0]?.name === query ? [rest[0], ...first, ...rest.slice(1)] : first.concat(rest);
}

const catalog = new Map(ranked.map(item => [item.name, item]));
const pairs = new Set(['SUMIFS', 'COUNTIFS', 'AVERAGEIFS', 'MAXIFS', 'MINIFS', 'AVERAGE.WEIGHTED', 'COUNTUNIQUEIFS', 'IFS', 'LET', 'SWITCH']);

interface FormulaReference {
	readonly start: number;
	readonly end: number;
	readonly range: SheetRange;
	readonly color: number;
}

export interface FormulaGuide {
	readonly item: SheetFunction;
	readonly start: number;
	readonly index: number;
	readonly parameters: readonly string[];
	readonly active: number;
}

interface Call {
	readonly name: string;
	readonly start: number;
	readonly open: number;
	index: number;
}

/** The ellipsis repeats one argument or a pair. LET ends in a result expression. */
function guideAt(call: Call, endsHere: boolean): FormulaGuide | undefined {
	const { name, start, index } = call;
	const item = catalog.get(name);
	if (!item?.parameters.length) return undefined;
	const { parameters } = item;
	const repeat = parameters.indexOf('…');
	let active = index;
	if (repeat >= 0 && index >= repeat) {
		const length = pairs.has(name) ? 2 : 1;
		active = repeat - length + (index - repeat) % length;
		if (endsHere && repeat + 1 < parameters.length && (index - repeat) % length === 0) active = repeat + 1;
	}
	return { item, start, index, parameters, active };
}

// Incomplete identifiers and unclosed strings are normal while typing.
const tokens = /"(?:[^"]|"")*"?|'(?:[^']|'')*'?|(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?|[\p{L}_][\p{L}\p{M}\p{N}_.]*|\S/giu;

export function formulaHelp(text: string, caret: number, names: readonly NamedRange[] = []) {
	const references: FormulaReference[] = [];
	const colors = new Map<string, number>();
	const stack: Call[] = [];
	let brackets: [number, number] | undefined;
	let guide: FormulaGuide | undefined;
	let previous = '', previousAt = 0, quoted = false;
	const parts = Array.from(text.matchAll(tokens));
	const ranges = new Map(names.map(entry => [entry.name.toUpperCase(), entry.range]));
	for (const [i, match] of parts.entries()) {
		const token = match[0], at = match.index!;
		if (token === '(') {
			const call = { name: previous.toUpperCase(), start: previousAt, open: at, index: 0 };
			stack.push(call);
		} else if (token === ')') {
			const call = stack.pop();
			if (call && (caret === at || caret === at + 1 || caret === call.open || caret === call.open + 1)) {
				if (!brackets || caret === at + 1 || caret === call.open + 1) brackets = [call.open, at];
			}
		} else if (token === ',') {
			const call = stack.at(-1);
			if (call) call.index++;
		} else if (token.startsWith('"') || token.startsWith("'")) {
			if (caret > at && (caret < at + token.length || caret === at + token.length && token.split(token[0]).length % 2 === 0)) quoted = true;
		} else if (previous !== ':' && parts[i + 1]?.[0] !== '(' && /^[\p{L}_]/u.test(token)) {
			const to = parts[i + 1]?.[0] === ':' ? parts[i + 2] : undefined;
			const area = to && parseSheetRange(token + ':' + to[0]);
			const range = area || ranges.get(token.toUpperCase()) || parseSheetRange(token);
			if (range) {
				const key = rangeLabel(range);
				const color = colors.get(key) ?? colors.size;
				colors.set(key, color);
				references.push({ start: at, end: area ? to!.index! + to![0].length : at + token.length, color, range });
			}
		}
		if (at < caret && (parts[i + 1]?.index ?? text.length) >= caret) {
			const current = findLast(stack, call => catalog.has(call.name));
			if (current) guide = guideAt(current, /^\s*(?:\)|$)/u.test(text.slice(caret)));
		}
		previous = token;
		previousAt = at;
	}
	const before = text.slice(0, caret);
	const prefix = !quoted && !/[\p{L}\p{M}\p{N}_.]/u.test(text[caret] ?? '')
		? /[=+\-*/^(,<>&]\s*([\p{L}_][\p{L}\p{M}\p{N}_.]*)?$/u.exec(before) : null;
	const canPoint = !quoted && /[=+\-*/^(,<>&:]\s*$/u.test(before) && /^\s*(?:[),+\-*/^<>=&:]|$)/u.test(text.slice(caret));
	return { guide, references, brackets, canPoint, prefix: prefix ? prefix[1] ?? '' : undefined };
}
