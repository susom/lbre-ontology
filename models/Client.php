<?php
namespace Stanford\LBRE;

use GuzzleHttp\Exception\ClientException;
use GuzzleHttp\Exception\GuzzleException;
use Exception;

class Client extends \GuzzleHttp\Client
{
    private $enc_credentials;

    private $em;

    public function __construct($em, array $config = ['Content-Type' => 'application/json'])
    {
        parent::__construct($config);

        $this->setEm($em);

    }

    public function generateBearerToken($url, $user, $pass){
//        $options = [
//            'headers' => ['Authorization' => 'Basic ' . $this->getEncCredentials()]
//        ];
        $options = [
            'grant_type' => 'client_credentials',
            'client_id' => $user,
            'client_secret' => $pass,
        ];
        $headers = [
            'Content-Type' => 'application/x-www-form-urlencoded',
            'Accept' => 'application/json',
        ];
        $response = $this->createRequest('post',$url, $headers, $options);

        $this->getEm()->emLog('Bearer generated');

        return $response;

    }

    /**
     * Sends a guzzle request
     * @param $method
     * @param $uri
     * @param array $options
     * @return mixed|string|void
     */
    public function createRequest($method, $uri = '', array $headers, array $options = []){
        try {
            $requestOptions = [
                'headers' => $headers,
            ];

            if (!empty($options)) {
                $requestOptions['form_params'] = $options;
            }

            // Guzzle 8 / guzzlehttp/psr7 3 (bundled from REDCap 17.5.x) sends the method exactly as given.
            // Older versions uppercased it. A lowercase "post"/"get" on the wire is rejected with 400 by
            // the LBRE auth and API servers, so normalise it here for every caller.
            $response = parent::request(strtoupper($method), $uri, $requestOptions);
            $code = $response->getStatusCode();

            if ($code == 200 || $code == 201 || $code == 202) {
                $content = $response->getBody()->getContents();
                if (is_array(json_decode($content, true))) {
                    return json_decode($content, true);
                }

                return $content;
            } else {
                throw new \Exception("Request has failed: $response");
            }

        } catch (\Exception $e) {
            \REDCap::logEvent("Error: $e");
            $this->getEm()->emError($e);
        } catch (\GuzzleException $e) {
            \REDCap::logEvent("Error: $e");
            $this->getEm()->emError($e);
        }
    }


    /**
     * @param $login
     * @param $password
     * @return void
     * Sets the basic auth credentials needed for requests
     */
    public function setEncCredentials($login, $password){
        if($login && $password)
            $this->enc_credentials = base64_encode("$login:$password");
    }

    public function getEncCredentials(){
        return $this->enc_credentials;
    }

    /**
     * @return mixed
     */
    public function getEm()
    {
        return $this->em;
    }

    /**
     * @param mixed $em
     */
    public function setEm($em): void
    {
        $this->em = $em;
    }

}
