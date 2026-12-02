<?php
/**
 * Scheduling harness for Revaltus Blog Sync 1.6.0.
 *
 * Runs the REAL RV_Blog_Sync::post_dates / content_hash / draft_removed
 * against minimal WordPress stubs. Lives outside the plugin folder.
 *
 *   php wordpress-plugin/tests/schedule-harness.php
 */

define( 'ABSPATH', __DIR__ . '/' );
define( 'RV_BLOG_SYNC_OPTION', 'rv_blog_sync_settings' );
define( 'RV_BLOG_SYNC_VERSION', 'harness' );

// Site is UTC-5 year-round for these cases; "now" is fixed.
$GLOBALS['rvh_now'] = strtotime( '2026-12-02 12:00:00 UTC' );

function current_time( $type, $gmt = 0 ) {
	return $GLOBALS['rvh_now'];
}
function get_gmt_from_date( $date ) {
	return gmdate( 'Y-m-d H:i:s', strtotime( $date . ' UTC' ) + 5 * 3600 );
}
function get_date_from_gmt( $date ) {
	return gmdate( 'Y-m-d H:i:s', strtotime( $date . ' UTC' ) - 5 * 3600 );
}
function get_post_meta( $id, $key = '', $single = false ) {
	return $single ? '' : array();
}
function update_post_meta() {
	return true;
}
function get_option( $key, $default = false ) {
	return $default;
}
function __( $t, $d = 'default' ) {
	return $t;
}
function apply_filters( $h, $v ) {
	return $v;
}

class WP_Query {
	public static $last_args = null;
	public $posts = array();
	public function __construct( $args = array() ) {
		self::$last_args = $args;
	}
}

require __DIR__ . '/../revaltus-blog-sync/includes/class-rv-categories.php';
require __DIR__ . '/../revaltus-blog-sync/includes/class-rv-sync.php';

$failures = 0;
function check( $label, $ok, $detail = '' ) {
	global $failures;
	if ( $ok ) {
		echo "PASS  {$label}\n";
	} else {
		$failures++;
		echo "FAIL  {$label}" . ( '' !== $detail ? "  ({$detail})" : '' ) . "\n";
	}
}

function dates( $post ) {
	return RV_Blog_Sync::post_dates( $post );
}

// Future day: local 06:00, GMT +5h, status future.
$d = dates( array( 'date_local' => '2026-12-10', 'date_gmt' => '2026-12-10T05:00:00Z', 'status' => 'future' ) );
check(
	'future date_local -> 06:00 local, GMT 11:00, future',
	$d && '2026-12-10 06:00:00' === $d['post_date'] && '2026-12-10 11:00:00' === $d['post_date_gmt'] && 'future' === $d['status'],
	json_encode( $d )
);

// Past day: no off-by-one, publish.
$d = dates( array( 'date_local' => '2026-12-01', 'status' => 'publish' ) );
check(
	'past date_local -> 06:00 local on the same day, publish',
	$d && '2026-12-01 06:00:00' === $d['post_date'] && '2026-12-01 11:00:00' === $d['post_date_gmt'] && 'publish' === $d['status'],
	json_encode( $d )
);

// Status is computed, not trusted from the feed.
$d = dates( array( 'date_local' => '2026-12-10', 'status' => 'publish' ) );
check( 'feed status publish is ignored for a future date', $d && 'future' === $d['status'] );
$d = dates( array( 'date_local' => '2026-11-01', 'status' => 'future' ) );
check( 'feed status future is ignored for a past date (moved back)', $d && 'publish' === $d['status'] );

// Today 06:00 local = 11:00 UTC, before now (12:00 UTC): publish.
$d = dates( array( 'date_local' => '2026-12-02' ) );
check( 'today at 06:00 local has already passed -> publish', $d && 'publish' === $d['status'] );

// Old feed: date_gmt only.
$d = dates( array( 'date_gmt' => '2026-11-20T10:00:00' ) );
check(
	'old feed (date_gmt only) keeps the old dates',
	$d && '2026-11-20T10:00:00' === $d['post_date_gmt'] && '2026-11-20 05:00:00' === $d['post_date'] && 'publish' === $d['status'],
	json_encode( $d )
);
$d = dates( array( 'date_gmt' => '2027-01-05 10:00:00', 'date_local' => '' ) );
check( 'old feed with future date_gmt is future', $d && 'future' === $d['status'] );

// Neither: null.
check( 'no dates -> null', null === dates( array( 'title' => 'x' ) ) && null === dates( array( 'date_local' => '', 'date_gmt' => '' ) ) );
check( 'malformed date_local without date_gmt -> null', null === dates( array( 'date_local' => 'tomorrow' ) ) );

// Hash changes with date_local and status.
$m = new ReflectionMethod( 'RV_Blog_Sync', 'content_hash' );
$m->setAccessible( true );
$base = array( 'title' => 't', 'html' => '<p>x</p>' );
$h0   = $m->invoke( null, $base );
check(
	'content hash reacts to date_local and status',
	$h0 !== $m->invoke( null, $base + array( 'date_local' => '2026-12-10' ) )
		&& $h0 !== $m->invoke( null, $base + array( 'status' => 'future' ) )
);

// draft_removed queries future posts too.
$m = new ReflectionMethod( 'RV_Blog_Sync', 'draft_removed' );
$m->setAccessible( true );
$m->invoke( null, array() );
check(
	'draft_removed query includes future',
	array( 'publish', 'future' ) === WP_Query::$last_args['post_status'],
	json_encode( WP_Query::$last_args['post_status'] )
);

echo $failures ? "\n{$failures} FAILED\n" : "\nALL PASS\n";
exit( $failures ? 1 : 0 );
